import test from "node:test";
import assert from "node:assert/strict";
import {MediaReferences} from "../src/bot/media-references";
import {proto} from "@whiskeysockets/baileys";

test("download references are scoped by chat, bounded, expiring, and detached from message mutation",()=>{
 let now=0;
 const cache=new MediaReferences(()=>now,100,2);
 const remember=(id:string,kind="imageMessage",fromMe=false)=>cache.remember({key:{remoteJid:"group@g.us",id,fromMe},message:{viewOnceMessageV2Extension:{message:{[kind]:{mediaKey:Buffer.alloc(32,3),directPath:"/original",jpegThumbnail:Buffer.alloc(1024)}}}}});
 remember("one");
 assert.equal(cache.resolve("other@g.us","one"),undefined);
 const saved=cache.resolve("group@g.us","one");
 assert.ok(saved?.imageMessage?.mediaKey?.length);
 assert.ok(saved?.imageMessage?.jpegThumbnail == null);
 (saved!.imageMessage!.mediaKey! as Buffer).fill(9);
 assert.equal(cache.resolve("group@g.us","one")?.imageMessage?.mediaKey?.[0],3);
 const complete={imageMessage:{mediaKey:Buffer.alloc(32,8),directPath:"/quote"}};
 assert.equal(cache.resolve("group@g.us","one",complete),complete);
 remember("two","videoMessage",true);remember("three","audioMessage");
 assert.equal(cache.resolve("group@g.us","one"),undefined);
 assert.ok(cache.resolve("group@g.us","two")?.videoMessage);
 cache.forget("group@g.us","two");assert.equal(cache.resolve("group@g.us","two"),undefined);
 now=100;assert.equal(cache.resolve("group@g.us","three"),undefined);
 cache.remember({key:{remoteJid:"group@g.us",id:"empty"},message:{imageMessage:{directPath:"/missing-key"}}});
 assert.equal(cache.resolve("group@g.us","empty"),undefined);
});
