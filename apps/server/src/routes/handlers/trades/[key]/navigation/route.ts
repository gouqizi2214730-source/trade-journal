import { readFilters } from "@fupanbook/core";
import { bad, handler, ok } from "@server/services/api";
import { getAdjacentTradeKeys, getTradeByKey } from "@server/services/trades-query";

export const GET = handler(
  async (request: Request, { params }: { params: Promise<{ key: string }> }) => {
    const { key } = await params;
    const row = getTradeByKey(key);
    if (!row) return bad("Trade not found", 404);
    const search = new URL(request.url).searchParams;
    return ok(
      getAdjacentTradeKeys(
        key,
        readFilters(search),
        search.get("tradeScope") === "account" ? row.accountId : undefined,
      ),
    );
  },
);
