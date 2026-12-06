export type WhatsAppDeviceMode = "web" | "android";

export function mainDeviceConfig(env: NodeJS.ProcessEnv = process.env): {mode:WhatsAppDeviceMode;authDir:string} {
  const mode = env.WA_DEVICE_MODE || "web";
  if (mode !== "web" && mode !== "android") throw new Error("WA_DEVICE_MODE harus web atau android.");
  return {mode,authDir:mode === "android" ? "auth_info_baileys_android" : "auth_info_baileys"};
}
export function deviceBrowser(mode:WhatsAppDeviceMode): [string,string,string] {
  return mode === "android" ? ["Aiko","Android","13"] : ["AIKO.OS","Chrome","1.0.0"];
}
