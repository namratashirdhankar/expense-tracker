// Routing for Insights features (analytics, recurring payments, budget alerts). Wired from app-main.ts.
import { analyticsRequest, isAnalyticsPath } from './analytics';
import { budgetAlertsRequest, isBudgetAlertsPath } from './budget-alerts';
import { isRecurringPath, recurringRequest } from './recurring';

export const isInsightsPath = (path: string) => isAnalyticsPath(path) || isRecurringPath(path) || isBudgetAlertsPath(path);

export function insightsRequest(request: Request, db: D1Database, userId: string): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (isAnalyticsPath(path)) return analyticsRequest(request, db, userId);
  if (isBudgetAlertsPath(path)) return budgetAlertsRequest(request, db, userId);
  return recurringRequest(request, db, userId);
}
