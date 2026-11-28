const { Parser } = require("htmlparser2");
const { escapeHtml } = require("../brand");

const allowed = new Set("p br div b strong i em u s blockquote ul ol li pre code a".split(" "));
const hidden = new Set(["script", "style", "template", "svg", "math"]);

function richMail(value) {
  const output = [];
  let suppressed = 0;
  const parser = new Parser({
    onopentag(tag, attrs) {
      if (hidden.has(tag)) suppressed++;
      if (suppressed || !allowed.has(tag)) return;
      let link = "";
      if (tag === "a" && attrs.href) {
        try {
          const url = new URL(attrs.href);
          if (["https:", "http:", "mailto:"].includes(url.protocol)) link = ` href="${escapeHtml(url.href)}"`;
        } catch { /* Keep the link label. */ }
      }
      output.push(`<${tag}${link}>`);
    },
    ontext(text) { if (!suppressed) output.push(escapeHtml(text)); },
    onclosetag(tag) {
      if (!suppressed && allowed.has(tag) && tag !== "br") output.push(`</${tag}>`);
      if (hidden.has(tag)) suppressed--;
    },
  });
  parser.end(String(value ?? ""));
  return output.join("");
}
module.exports = { richMail };
