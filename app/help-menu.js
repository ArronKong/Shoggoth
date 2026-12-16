"use strict";

const DOCUMENTATION_URL = "https://github.com/ArronKong/Shoggoth#readme";
const REPORT_ISSUE_URL = "https://github.com/ArronKong/Shoggoth/issues/new";

/**
 * Builds the native Electron Help menu template item.
 * Always includes Troubleshooting -> Toggle Developer Tools, including in packaged builds.
 */
function buildHelpMenuTemplate({
  T,
  openExternal,
  openLogsFolder,
  saveDiagnosticReport,
  toggleDevTools,
}) {
  const troubleshootingSubmenu = [
    toggleDevTools
      ? {
          label: T("menu.help.toggleDevTools"),
          accelerator: process.platform === "darwin" ? "Alt+Command+I" : "Ctrl+Shift+I",
          click: () => toggleDevTools(),
        }
      : {
          role: "toggleDevTools",
          label: T("menu.help.toggleDevTools"),
        },
  ];

  const submenu = [
    {
      label: T("menu.help.documentation"),
      click: () => openExternal(DOCUMENTATION_URL),
    },
    {
      label: T("menu.help.reportIssue"),
      click: () => openExternal(REPORT_ISSUE_URL),
    },
    { type: "separator" },
    {
      label: T("menu.help.openLogsFolder"),
      click: () => openLogsFolder(),
    },
    ...(typeof saveDiagnosticReport === "function"
      ? [
          {
            label: T("menu.help.saveDiagnosticReport"),
            click: () => saveDiagnosticReport(),
          },
        ]
      : []),
    {
      label: T("menu.help.troubleshooting"),
      submenu: troubleshootingSubmenu,
    },
  ];

  return {
    role: "help",
    label: T("menu.help"),
    submenu,
  };
}

module.exports = {
  DOCUMENTATION_URL,
  REPORT_ISSUE_URL,
  buildHelpMenuTemplate,
};
