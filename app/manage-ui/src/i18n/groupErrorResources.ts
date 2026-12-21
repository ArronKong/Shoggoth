// Group chat natural-language error copy loads alongside GroupChatPanel, keeping the initial bundle within budget.
import "./chatErrorResources";
import i18n from "./index";
import { GROUP_ERROR_EN, GROUP_ERROR_ZH } from "./groupErrorCatalog";

i18n.addResourceBundle(
  "zh-CN",
  "translation",
  { groupChat: { errors: GROUP_ERROR_ZH } },
  true,
  true,
);
i18n.addResourceBundle("en", "translation", { groupChat: { errors: GROUP_ERROR_EN } }, true, true);
