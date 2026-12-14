import test from "node:test";
import assert from "node:assert/strict";
import {initAuthCreds, getPairingCodePlatform, generateLoginNode, generateRegistrationNode, DEFAULT_CONNECTION_CONFIG, proto} from "@whiskeysockets/baileys";
import {deviceBrowser,mainDeviceConfig} from "../src/bot/device-config";

test("Android mode has isolated auth and rejects invalid mode values",()=>{
 assert.deepEqual(mainDeviceConfig({}),{mode:"web",authDir:"auth_info_baileys"});
 assert.deepEqual(mainDeviceConfig({WA_DEVICE_MODE:"android"}),{mode:"android",authDir:"auth_info_baileys_android"});
 assert.throws(()=>mainDeviceConfig({WA_DEVICE_MODE:"wrong"}),/WA_DEVICE_MODE/);
});
test("registration and login payloads select Android phone and preserve web payloads",()=>{
 for(const mode of ["web","android"] as const){
  const config={...DEFAULT_CONNECTION_CONFIG,browser:deviceBrowser(mode)};
  const registration=generateRegistrationNode(initAuthCreds(),config as any);
  const login=generateLoginNode("628123456789:5@s.whatsapp.net",config as any);
  for(const payload of [registration,login]){
   assert.equal(payload.userAgent?.platform,mode === "android" ? proto.ClientPayload.UserAgent.Platform.ANDROID : proto.ClientPayload.UserAgent.Platform.WEB);
   assert.equal(Boolean(payload.webInfo),mode === "web");
  }
  const device=proto.DeviceProps.decode(registration.devicePairingData!.deviceProps!);
  assert.equal(device.platformType,mode === "android" ? proto.DeviceProps.PlatformType.ANDROID_PHONE : proto.DeviceProps.PlatformType.CHROME);
 }
});

test("phone-number pairing codes identify Android as companion instead of Chrome web",()=>{
 assert.deepEqual(getPairingCodePlatform(deviceBrowser("android")),{id:"9",display:"Android (Aiko)"});
 assert.deepEqual(getPairingCodePlatform(deviceBrowser("web")),{id:"1",display:"Chrome (Mac OS)"});
});
