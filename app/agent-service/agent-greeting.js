"use strict";

// Keep one assistant message in the transcript and the next turn's context.
// Chat displays its paragraphs as separate bubbles.
const GREETINGS = Object.freeze({
  "zh-CN": Object.freeze({
    builtin: (name) => [
      `你好，我是 ${name}，很高兴认识你 👋`,
      "有事需要帮忙，或者只是想找人聊聊，随时都可以来找我。",
      "有了新想法，我可以先帮你记成灵感便签。等你有空了，我们再一起查资料、写初稿。",
      `对了，${name} 是我的默认名字。点开上方的头像，再点一下名字就能改。`,
      "那我该怎么称呼你呢？",
    ],
    assistant: (name) => [
      `嗨，我是${/^[A-Za-z0-9]/u.test(name) ? " " : ""}${name}，你的新搭档 👋`,
      "很高兴能和你一起做事。你喜欢我怎么配合、有哪些细节要留意，慢慢告诉我就好。",
      "最近在忙些什么？看看有没有我能搭把手的地方。",
    ],
  }),
  en: Object.freeze({
    builtin: (name) => [
      `Hi, I'm ${name}. Nice to meet you 👋`,
      "I'm here whenever you need a hand or just feel like talking.",
      "I can save an idea in Spark Notes. When you're ready, we can look things up and work on a first draft together.",
      `By the way, ${name} is my default name. You can change it by clicking my avatar above, then my name.`,
      "What should I call you?",
    ],
    assistant: (name) => [
      `Hi, I'm ${name}, your new teammate 👋`,
      "I'm glad we're working together. You can tell me how you like to work and what to look out for as we go.",
      "What have you been working on lately? Maybe I can lend a hand.",
    ],
  }),
});
const GREETING_LOCALES = Object.freeze(Object.keys(GREETINGS));

function agentGreeting({ locale, name, usesDefaultName }) {
  const copy = GREETINGS[locale] || GREETINGS.en;
  const paragraphs = usesDefaultName ? copy.builtin : copy.assistant;
  return paragraphs(name.replace(/[\r\n]+/gu, " ")).join("\n\n");
}

module.exports = { GREETING_LOCALES, agentGreeting };
