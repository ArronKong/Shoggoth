#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const modalSrc = fs.readFileSync(
  path.join(root, "app/manage-ui/src/pages/cron/CronRunReportModal.tsx"),
  "utf8",
);
const calendarSrc = fs.readFileSync(
  path.join(root, "app/manage-ui/src/pages/CronCalendar.tsx"),
  "utf8",
);
const cronPageSrc = fs.readFileSync(
  path.join(root, "app/manage-ui/src/pages/CronPage.tsx"),
  "utf8",
);
const dashboardSrc = fs.readFileSync(
  path.join(root, "app/manage-ui/src/pages/DashboardPage.tsx"),
  "utf8",
);

// 1. CronRunReportModal: PillTabs for Report & Run history, paginated getCronRunsPage, trajectory, unconditional Run now + Pause/Resume
assert.match(modalSrc, /import PillTabs from "\.\.\/\.\.\/components\/PillTabs"/, "Modal should reuse PillTabs");
assert.match(modalSrc, /getCronRunsPage\(/, "Run history tab should paginate via getCronRunsPage");
assert.match(modalSrc, /getCronRunTrajectory\(/, "Run history detail should load Agent trajectory via getCronRunTrajectory");
assert.match(modalSrc, /getNativeCronRunDelivery\(/, "Historical run selection should use getNativeCronRunDelivery for native runs");
assert.match(modalSrc, /getCronLatestDelivery\(/, "Historical run selection should fall back to getCronLatestDelivery");
assert.match(modalSrc, /createAsyncRequestController/, "Modal should guard stale async responses with createAsyncRequestController");
assert.match(modalSrc, /trajectory\?\.supported/, "Agent trajectory section should only render when supported is true");
assert.doesNotMatch(modalSrc, /failed && !missedSchedule && backendId && rerun\?\.jobId/, "Run now should not be gated on failed runs only");
assert.match(modalSrc, /onToggleEnabled/, "Modal should support Pause/Resume header toggle");

// 2. CronCalendar: anchored Base UI Popover with Run now, Pause/Resume, History, Edit
assert.match(calendarSrc, /from "@base-ui\/react\/popover"/, "CronCalendar should use Base UI Popover");
assert.match(calendarSrc, /data-cron-calendar-popover="true"/, "CronCalendar should render the anchored quick-action popover");
assert.match(calendarSrc, /onRunNow/, "CronCalendar popover should expose Run now");
assert.match(calendarSrc, /onToggleEnabled/, "CronCalendar popover should expose Pause/Resume");
assert.match(calendarSrc, /onOpenHistory/, "CronCalendar popover should expose History");
assert.match(calendarSrc, /onEditJob/, "CronCalendar popover should expose Edit");

// 3. CronPage: History action in List view + paused confirmation prompt preserved
assert.match(cronPageSrc, /openRunHistory\(job\)/, "CronPage List view should include History row action");
assert.match(cronPageSrc, /cron\.runAndEnableConfirm/, "CronPage should preserve paused-task resume confirmation");
assert.match(cronPageSrc, /initialTab=\{reportInitialTab\}/, "CronPage should pass initialTab to CronRunReportModal");

// 4. DashboardPage: backward compatible caller
assert.match(dashboardSrc, /<CronRunReportModal/, "DashboardPage still renders CronRunReportModal");

console.log("cron run history and calendar popover regression: PASS");
