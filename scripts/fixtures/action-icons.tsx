import { useState } from "react";
import { createRoot } from "react-dom/client";
import { NAV_ICON_COMPONENTS } from "../../app/manage-ui/src/components/NavIcons";
import * as actions from "../../app/manage-ui/src/components/ActionIcons";
import ConnectorAddButton from "../../app/manage-ui/src/components/ConnectorAddButton";
import Modal from "../../app/manage-ui/src/components/Modal";
import SearchCapsule from "../../app/manage-ui/src/components/SearchCapsule";
import {
  IconExcerptMessage,
  IconPlus,
  IconRemoveAttachment,
} from "../../app/manage-ui/src/pages/chatIcons";
import InspirationActionIcon from "../../app/manage-ui/src/pages/InspirationActionIcon";
import { SettingsIcon } from "../../app/manage-ui/src/pages/settings/SettingsIcons";
import { IcMessage } from "../../app/manage-ui/src/pages/workboard/icons";
import "../../app/manage-ui/src/pages/ChatSelectionTools.css";
import { IconPlus as CronPlus } from "../../app/manage-ui/src/pages/cron/cronIcons";
import connectors from "../../app/manage-ui/src/pages/ConnectorsPage.module.css";
import "../../app/manage-ui/src/pages/ChatModelMenu.css";
import "../../app/manage-ui/src/pages/ChatPage.css";
import "../../app/manage-ui/src/styles.css";
import "../../app/manage-ui/src/manage-skin.css";

const Agent = NAV_ICON_COMPONENTS["/agents"],
  Chat = NAV_ICON_COMPONENTS["/chat"];

function Fixture() {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
  return (
    <main style={{ display: "flex", alignItems: "center", gap: 12, padding: 24 }}>
      {/* biome-ignore lint/a11y/useValidAnchor: preserve baseline anchor element */}
      <a className="nav-link" id="agent">
        <Agent className="nav-icon" />
      </a>
      {/* biome-ignore lint/a11y/useValidAnchor: preserve baseline anchor element */}
      <a className="nav-link active" id="nav-chat">
        <Chat className="nav-icon" />
      </a>
      <button type="button" className="chat-aside__action" data-icon-button="" aria-label="新建">
        <IconPlus />
      </button>
      <div
        className="model-menu model-menu--catalog chat-composer-menu-surface session-menu ui-floating-surface"
        style={{ display: "contents" }}
      >
        <button
          type="button"
          className="session-menu__create"
          data-icon-button=""
          aria-label="新会话"
        >
          <IconPlus />
        </button>
      </div>
      <div className="management-page cron-page" style={{ display: "contents" }}>
        <div className="cron-actions">
          <button type="button" className="btn-primary cron-new">
            <CronPlus />
            新建
          </button>
        </div>
      </div>
      <div id="add" className={connectors.service}>
        <ConnectorAddButton name="Local" onClick={() => {}} />
      </div>
      <div id="disabled" className={connectors.service}>
        <ConnectorAddButton name="Local" disabled onClick={() => {}} />
      </div>
      <div id="remove" style={{ position: "relative", width: 22 }}>
        <button type="button" className="chat-att-x" aria-label="移除">
          <IconRemoveAttachment />
        </button>
      </div>
      <div id="search">
        <SearchCapsule value="" ariaLabel="搜索" collapsible onChange={() => {}} />
      </div>
      <button type="button" id="details" onClick={() => setOpen(true)}>
        详情
      </button>
      <div
        id="icon-states"
        style={{ position: "absolute", top: 160, left: 24, display: "flex", gap: 8 }}
      >
        {Object.entries(actions).map(([name, Icon]) => (
          <button
            key={name}
            type="button"
            data-icon-button=""
            aria-label={name}
            aria-pressed={selected === name}
            className="chat-aside__action"
            onClick={() => setSelected(name)}
          >
            <Icon size={20} />
          </button>
        ))}
      </div>
      <div className="chat-composer__bar" style={{ position: "absolute", top: 240 }}>
        <button type="button" className="chat-iconbtn chat-send" aria-label="发送">
          <actions.IconSend size={18} />
        </button>
      </div>
      <div id="chat-bubbles" style={{ position: "absolute", top: 310, display: "flex", gap: 12 }}>
        <InspirationActionIcon name="session" />
        <SettingsIcon name="chat" />
        <button type="button" className="wb-card-iconbtn" style={{ width: 24 }}>
          <IcMessage />
        </button>
        <button
          type="button"
          className="chat-excerpt-mark is-chat"
          style={{ position: "relative" }}
        >
          <IconExcerptMessage />
        </button>
      </div>
      <Modal title="详情" open={open} onClose={() => setOpen(false)} />
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
