"use strict";

const startup = process.env.STARTUP_CONVERSATION_ENGINE?.trim().toLowerCase();
const noThemeLock = engine => ["v40", "v50", "v51", "v52", "v53"].includes(engine);
const DEFAULT_CONVERSATION_ENGINE = noThemeLock(startup) ? startup : "v53";
const usesWorkScope = engine => engine === "v52" || engine === "v53";
const usesLineConsent = engine => engine === "v51" || usesWorkScope(engine);

module.exports = { DEFAULT_CONVERSATION_ENGINE, noThemeLock, usesLineConsent, usesWorkScope };
