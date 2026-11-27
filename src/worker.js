import { routePartykitRequest } from "partyserver";
import { YServer } from "y-partyserver";
import { routeParcel } from "./parcel.js";
export { ParcelLedger, ParcelWorkflow } from "./parcel.js";

// Keep YServer's stock sync, awareness, lifecycle, and hibernation defaults.
// Its default onLoad/onSave hooks do not persist document contents.
export class PresenceRoom extends YServer {}

const ROOM_PATH = /^\/parties\/presence-room\/(?:run-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/parcels" || pathname.startsWith("/api/parcels/")) {
      return (await routeParcel(request, env)) ?? new Response("Not found", { status: 404 });
    }
    if (pathname === "/api/version") {
      return Response.json({
        app: "presence-lab",
        yPartyserver: "2.2.0",
        partyserver: "0.5.10",
        persistence: "none",
      }, { headers: { "Cache-Control": "no-store" } });
    }
    if (pathname.startsWith("/parties/")) {
      if (!ROOM_PATH.test(pathname)) {
        return new Response("Invalid room", { status: 400 });
      }
      return (await routePartykitRequest(request, env)) ??
        new Response("Room not found", { status: 404 });
    }
    return env.ASSETS.fetch(request);
  },
};
