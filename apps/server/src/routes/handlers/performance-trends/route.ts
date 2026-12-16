import { readFilters } from "@fupanbook/core";
import { accounts, db } from "@server/db";
import { performanceTrends } from "@fupanbook/shared/performance-trends";
import { handler, ok } from "@server/services/api";
import { getTimeZone } from "@server/services/settings";
import { queryTrades } from "@server/services/trades-query";

export const GET = handler((request: Request) => {
  const { trades } = queryTrades(readFilters(new URL(request.url).searchParams));
  const currencies = new Map(
    db
      .select({ id: accounts.id, currency: accounts.currency })
      .from(accounts)
      .all()
      .map((account) => [account.id, account.currency]),
  );
  return ok({
    trends: performanceTrends(trades),
    currencies: [
      ...new Set(
        trades
          .filter((trade) => trade.status !== "open" && trade.closedAt)
          .map((trade) => currencies.get(trade.accountId) ?? "USD"),
      ),
    ],
    timeZone: getTimeZone(),
  });
});
