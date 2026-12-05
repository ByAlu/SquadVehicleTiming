"use strict";

const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const root = join(__dirname, "..");
const page = readFileSync(join(root, "index.html"), "utf8");
writeFileSync(join(root, "debug.html"), page
  .replace("<title>Squad Vehicle Timing</title>", "<title>Squad Vehicle Timing (Debug)</title>")
  .replace("</head>", '  <script src="tools/collision-editor.js" defer></script>\n</head>'));
