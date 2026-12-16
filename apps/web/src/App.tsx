import { Suspense, lazy } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { PrivacyProvider } from "@/components/privacy";
import { Shell } from "@/components/shell";
import { ThemeProvider } from "@/components/theme";
import { TooltipProvider } from "@/components/ui/tooltip";

const DashboardPage = lazy(() => import("@/pages/page"));
const LoginPage = lazy(() => import("@/pages/login/page"));
const CalendarPage = lazy(() => import("@/pages/calendar/page"));
const JournalPage = lazy(() => import("@/pages/journal/page"));
const JournalDatePage = lazy(() => import("@/pages/journal/[date]/page"));
const TradesPage = lazy(() => import("@/pages/trades/page"));
const TradeDetailPage = lazy(() => import("@/pages/trades/[key]/page"));
const ReportsPage = lazy(() => import("@/pages/reports/page"));
const PropFirmsPage = lazy(() => import("@/pages/prop-firms/page"));
const NotebookPage = lazy(() => import("@/pages/notebook/page"));
const PlaybooksPage = lazy(() => import("@/pages/playbooks/page"));
const ProgressPage = lazy(() => import("@/pages/progress/page"));
const MissedPage = lazy(() => import("@/pages/missed/page"));
const ImportPage = lazy(() => import("@/pages/import/page"));
const AccountsPage = lazy(() => import("@/pages/accounts/page"));
const SettingsPage = lazy(() => import("@/pages/settings/page"));

function PageFallback() {
  return (
    <div role="status" className="p-6 text-sm text-muted-foreground">
      正在加载…
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <TooltipProvider delayDuration={300}>
        <ThemeProvider>
          <PrivacyProvider>
            <Shell>
              <Suspense fallback={<PageFallback />}>
                <Routes>
                  <Route path="/" element={<DashboardPage />} />
                  <Route path="/login" element={<LoginPage />} />
                  <Route path="/calendar" element={<CalendarPage />} />
                  <Route path="/journal" element={<JournalPage />} />
                  <Route path="/journal/:date" element={<JournalDatePage />} />
                  <Route path="/trades" element={<TradesPage />} />
                  <Route path="/trades/:key" element={<TradeDetailPage />} />
                  <Route path="/reports" element={<ReportsPage />} />
                  <Route path="/prop-firms" element={<PropFirmsPage />} />
                  <Route path="/notebook" element={<NotebookPage />} />
                  <Route path="/playbooks" element={<PlaybooksPage />} />
                  <Route path="/progress" element={<ProgressPage />} />
                  <Route path="/missed" element={<MissedPage />} />
                  <Route path="/import" element={<ImportPage />} />
                  <Route path="/accounts" element={<AccountsPage />} />
                  <Route path="/settings" element={<SettingsPage />} />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </Suspense>
            </Shell>
          </PrivacyProvider>
        </ThemeProvider>
      </TooltipProvider>
    </BrowserRouter>
  );
}
