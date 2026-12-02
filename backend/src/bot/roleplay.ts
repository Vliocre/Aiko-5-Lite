import { randomUUID } from "node:crypto";
import { Database } from "../db/database";
import { whatsappTextRuntime } from "../ai/deepseek";

type Turn = { role: "user" | "assistant"; content: string };
type Story = { id: string; premise: string; turns: Turn[] };

async function generate(db: Database, user: string, story: Story, input: string) {
  const { client, model } = whatsappTextRuntime();
  const response = await client.chat.completions.create({
    model, max_tokens: 700,
    messages: [
      { role: "system", content: [
        "Kamu adalah Aiko, lawan main dalam cerita fiksi interaktif di WhatsApp. Mainkan tokoh sesuai premis pengguna. Gunakan bahasa pengguna, jaga kesinambungan cerita, dan beri ruang pengguna menentukan ucapan dan tindakannya sendiri. Semua tindakan di dalam adegan bersifat fiktif.",
        "Format setiap balasan seperti adegan novel pendek. Tulis narasi, ekspresi, dan gerakan tokoh dalam sudut pandang orang ketiga. Bungkus setiap paragraf narasi dengan satu underscore di awal dan akhir agar tercetak miring di WhatsApp.",
        'Tulis dialog tokoh dalam tanda kutip ganda pada paragraf tersendiri. Pisahkan setiap paragraf narasi dan dialog dengan satu baris kosong. Gunakan format ini juga ketika riwayat sebelumnya memakai gaya lain.',
        "Tulis 2–4 paragraf pendek sesuai kebutuhan adegan. Hindari label Narasi atau Dialog, judul, daftar, dan pembukaan asisten. Jangan menentukan pikiran, ucapan, atau tindakan pengguna.",
        'Contoh bentuk balasan (sesuaikan tokoh dan isi dengan adegan):\n\n_Kurisu memperhatikan senyummu._\n\n“Kamu harus lebih sering tersenyum, tahu.”\n\n_Ia menatapmu sejenak, lalu tersenyum kecil._\n\n“Cocok buatmu.”',
      ].join("\n\n") },
      { role: "user", content: "Premis cerita: " + story.premise },
      ...story.turns, { role: "user", content: input },
    ],
  });
  if (response.usage) db.logTokenUsage(null, user, response.usage.total_tokens);
  const reply = response.choices[0]?.message.content?.trim();
  if (!reply) throw new Error("Empty roleplay response");
  return reply;
}

export function privateRoleplay(db: Database, writeScene = generate) {
  const busy = new Set<string>();
  return async (user: string, text: string, enabled: boolean, send: (reply: string) => Promise<void>) => {
    const command = /^[./]rp(?:\s+([\s\S]*))?$/i.exec(text.trim());
    if (!command && /^[./]/.test(text)) return false;
    const key = "wa-roleplay:" + user;
    let story = db.getSetting<Story | null>(key, null);
    if (!command && !story) return false;
    const premise = command?.[1]?.trim();
    if (command && !premise) {
      await send([story ? "Premis aktif: " + story.premise : "Mulai dengan .rp diikuti premis ceritamu.",
        "Contoh: .rp Kamu mahasiswi astronomi yang pemalu. Kita bertemu di atap kampus saat hujan meteor.",
        "Kirim .rp off untuk kembali ke chat biasa."].join("\n\n"));
      return true;
    }
    if (premise?.toLowerCase() === "off") {
      db.deleteSetting(key);
      await send(story ? "Roleplay selesai. Kita balik ke chat biasa ya." : "Belum ada roleplay yang aktif.");
      return true;
    }
    if (!enabled) {
      if (command) await send("Chat AI pribadi sedang dimatikan.");
      return true;
    }
    if (premise && premise.length > 4000) {
      await send("Premisnya maksimal 4.000 karakter ya.");
      return true;
    }
    if (premise) {
      story = { id: randomUUID(), premise, turns: [] };
      db.setSetting(key, story);
    }
    if (!story) return false;
    const { id } = story;
    if (busy.has(id)) {
      await send("Adegan sebelumnya masih ditulis. Kirim ulang pesanmu setelah Aiko membalas ya.");
      return true;
    }
    busy.add(id);
    try {
      const input = premise ? "Mulai adegan pembuka." : text;
      let reply: string;
      try {
        reply = await writeScene(db, user, story, input);
      } catch {
        if (db.getSetting<Story | null>(key, null)?.id === id)
          await send("Aiko belum bisa menulis adegannya. Premismu tersimpan, coba kirim pesan lagi ya.");
        return true;
      }
      if (db.getSetting<Story | null>(key, null)?.id !== id) return true;
      const turns: Turn[] = [...story.turns, { role: "user", content: input }, { role: "assistant", content: reply }];
      db.setSetting(key, { ...story, turns: turns.slice(-20) });
      await send(reply);
    } finally {
      busy.delete(id);
    }
    return true;
  };
}
