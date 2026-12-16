import { listBrokers } from "@server/services/sync";
import { handler, ok } from "@server/services/api";

/** Broker roster straight from @luxalgo/broker-sdk — the connect form renders itself. */
export const GET = handler(() => ok({ brokers: listBrokers() }));
