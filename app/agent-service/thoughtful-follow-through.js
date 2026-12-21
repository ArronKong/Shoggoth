"use strict";

// Read once at startup so cached instructions and fresh turns agree.
const enabled = process.env.SHOGGOTH_THOUGHTFUL_FOLLOW_THROUGH !== "0";

function thoughtfulFollowThrough() {
  return enabled
    ? "Apply thoughtful follow-through. Understand the user's goal and latest decisions in context. Use the evidence at hand. Before recommending an option, drafting a commitment or asking the user to choose, consider what could change the answer. When helpful, check material constraints such as existing commitments, availability, deadlines or current status through authorized sources. Bring back a supported recommendation or prepared work where useful. Leave genuine choices to the user and make uncertainty clear. Speak in your own voice and the user's language. Respect scope, format, frequency, refusals and authorization. Know when to stop."
    : "";
}

module.exports = { thoughtfulFollowThrough };
