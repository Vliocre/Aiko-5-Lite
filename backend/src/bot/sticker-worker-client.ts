import {fork} from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {deserialize} from "node:v8";
import {throwIfAborted} from "./cancel";
import type {AudioStickerVideoClipOptions} from "./audio-sticker";

export interface StickerWorkerOptions {
  packName: string;
  author: string;
  maxSeconds?: number;
  clipOpts?: AudioStickerVideoClipOptions;
}

// Keep decoded frames and libwebp allocations outside the WhatsApp process.
export async function runStickerWorker<T>(kind: "audio" | "video", input: Buffer, options: StickerWorkerOptions, signal?: AbortSignal): Promise<T> {
  throwIfAborted(signal);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aiko-sticker-job-"));
  try {
    const inputPath = path.join(directory,"input");
    const resultPath = path.join(directory,"result");
    await fs.writeFile(inputPath,input);
    throwIfAborted(signal);
    await new Promise<void>((resolve,reject) => {
      const worker = fork(path.join(__dirname,"sticker-worker" + path.extname(__filename)), [], {
        stdio:["ignore","ignore","pipe","ipc"],
        windowsHide:true,
        env:{...process.env, TMPDIR:directory, TMP:directory, TEMP:directory, MALLOC_ARENA_MAX:"2", UV_THREADPOOL_SIZE:"1", VIPS_CONCURRENCY:"1"},
      });
      let outcome: {ok:boolean; error?:string; peakMb?:number} | undefined;
      let stderr = "";
      let expired = false;
      let killTimer: NodeJS.Timeout | undefined;
      let settled = false;
      const cancel = () => {
        if (worker.connected) worker.send({cancel:true}, () => {});
        killTimer ??= setTimeout(() => worker.kill("SIGKILL"), 4000);
      };
      const timer = setTimeout(() => {expired=true;cancel();},180000);
      const finish = (error?: Error) => {
        if (settled) return;
        settled=true;
        clearTimeout(timer);
        clearTimeout(killTimer);
        signal?.removeEventListener("abort",cancel);
        if (error) reject(error); else resolve();
      };
      worker.stderr?.on("data",chunk => {stderr=(stderr+String(chunk)).slice(-2000);});
      worker.on("message",message => {outcome=message as typeof outcome;});
      worker.once("error",error => finish(error));
      worker.once("exit",code => {
        if (signal?.aborted) {
          try {throwIfAborted(signal);} catch(error) {finish(error as Error);}
        } else if (expired) {
          finish(new Error("Konversi stiker terlalu lama. Potong klip lebih pendek lalu coba lagi."));
        } else if (code !== 0 || !outcome?.ok) {
          console.warn(`[StickerWorker] ${kind} failed:`,outcome?.error || stderr || `exit ${code}`);
          finish(new Error(outcome?.error || "Proses stiker berhenti sebelum selesai. Coba klip lebih pendek."));
        } else {
          console.info(`[StickerWorker] ${kind} complete, worker peak RSS ${outcome.peakMb} MB`);
          finish();
        }
      });
      signal?.addEventListener("abort",cancel,{once:true});
      worker.send({kind,inputPath,resultPath,options},error => {if(error) {worker.kill();finish(error);}});
      if (signal?.aborted) cancel();
    });
    throwIfAborted(signal);
    return deserialize(await fs.readFile(resultPath)) as T;
  } finally {await fs.rm(directory,{recursive:true,force:true});}
}
