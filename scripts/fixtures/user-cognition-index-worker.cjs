"use strict";
// Isolated performance fixture. A rebuild never mutates the index in use.
const { parentPort, workerData } = require("node:worker_threads");
const { lexicalTerms } = require("../../app/agent-service/memory-content");
parentPort.once("message", () => {
  parentPort.postMessage(new Map(workerData.map(([id, content]) => [id, lexicalTerms(content)])));
});
