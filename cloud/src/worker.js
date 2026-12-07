/*
 * 雲端版入口（Cloudflare Workers）
 * - 靜態網頁（web/ 資料夾）由 Workers Static Assets 直接提供，不經過這支程式
 * - /api/* 轉交給全站唯一的 Engine（Durable Object），所有使用者共用同一份即時狀態
 */
export { Engine } from "./engine.js";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
      const stub = env.ENGINE.get(env.ENGINE.idFromName("station"));
      return stub.fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};
