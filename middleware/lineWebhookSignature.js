"use strict";

const { createHmac, timingSafeEqual } = require("node:crypto");

function validLineSignature(secret, payload, signature) {
  if (!secret || !Buffer.isBuffer(payload) || typeof signature !== "string") return false;
  const expected = createHmac("sha256", secret).update(payload).digest("base64");
  const supplied = Buffer.from(signature, "utf8");
  const wanted = Buffer.from(expected, "utf8");
  return supplied.length === wanted.length && timingSafeEqual(supplied, wanted);
}

module.exports = { validLineSignature };
