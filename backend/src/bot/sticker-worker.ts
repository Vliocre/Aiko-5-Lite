import fs from "node:fs/promises";
import {serialize} from "node:v8";
import sharp from "sharp";
import {encodeVideoAudioSticker} from "./audio-sticker";
import {encodeVideoSticker} from "./sticker";
import {StickerWorkerOptions} from "./sticker-worker-client";
import {throwIfAborted} from "./cancel";

sharp.cache(false);
sharp.concurrency(1);
const controller = new AbortController();
let running = false;
process.on("SIGTERM",()=>controller.abort());
process.on("disconnect",()=>controller.abort());
process.on("message",async (job: {cancel?:boolean;kind:"audio"|"video";inputPath:string;resultPath:string;options:StickerWorkerOptions}) => {
  if (job.cancel) {controller.abort();return;}
  if (running) return;
  running=true;
  let outcome: {ok:boolean;error?:string;peakMb?:number};
  try {
    const input = await fs.readFile(job.inputPath);
    throwIfAborted(controller.signal);
    const result = job.kind === "audio"
      ? await encodeVideoAudioSticker(input,job.options.packName,job.options.author,job.options.clipOpts,controller.signal)
      : await encodeVideoSticker(input,job.options.packName,job.options.author,job.options.maxSeconds,controller.signal);
    throwIfAborted(controller.signal);
    await fs.writeFile(job.resultPath,serialize(result));
    outcome={ok:true,peakMb:Math.round(process.resourceUsage().maxRSS/1024)};
  } catch(error) {outcome={ok:false,error:error instanceof Error ? error.message : "Konversi gagal."};}
  if (process.connected) process.send!(outcome,()=>{process.disconnect();});
});
