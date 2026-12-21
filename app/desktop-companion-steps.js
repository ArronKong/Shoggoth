"use strict";
const { sameWindow } = require("./core/companion-intent");

// For operations that depend on a newly visible control, accept one *complete*
// function at a time. The ordinal is not authority. Each step still goes
// through the ordinary resolver, single-use grant and window checks.
function createStepSequence() {
  let first,
    original,
    allowed = true;
  const issued = new Set();
  return {
    get active() {
      return issued.size > 0;
    },
    take(number, plan, question, focus) {
      const q = question.normalize("NFKC").toLowerCase();
      if (
        !allowed ||
        !focus ||
        number !== issued.size + 1 ||
        number > 5 ||
        plan.app !== "@current" ||
        plan.steps.length !== 1 ||
        (first && (!sameWindow(first, focus) || original !== q))
      )
        return;
      const step = plan.steps[0];
      const target = step.target?.normalize("NFKC").toLowerCase().trim();
      let key;
      if (step.action === "scroll") {
        const terms = {
          up: /向上|往上|上滚|上滑|\bup\b/,
          down: /向下|往下|下滚|下滑|\bdown\b/,
          left: /向左|往左|左滚|左滑|\bleft\b/,
          right: /向右|往右|右滚|右滑|\bright\b/,
        };
        if (!terms[step.direction].test(q) || (target && !q.includes(target))) return;
        key = "scroll";
      } else if (
        step.action === "click" &&
        target &&
        !target.startsWith("@") &&
        q.includes(target)
      ) {
        key = "click/" + target;
      } else if (
        step.action === "type" &&
        target &&
        q.includes(target) &&
        question.includes(step.text)
      ) {
        key = "type/" + target;
      } else return;
      if (issued.has(key)) return;
      issued.add(key);
      first ??= focus;
      original = q;
      allowed = false;
      return { number, focus: first };
    },
    observe(outcome) {
      allowed =
        outcome?.status === "dispatched" &&
        outcome.completed === 1 &&
        ["scroll_observed", "title_changed", "text_visible"].includes(outcome.observation?.result);
      return allowed && issued.size < 5;
    },
  };
}
module.exports = { createStepSequence };
