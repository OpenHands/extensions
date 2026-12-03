/* Live Builder App: registers the "Live Builder" panel beside the chat, and a
   page that explains where to find it (the manifest needs a routed page, and
   it is where an Agent Canvas without conversation panels says so). */

import { mountPanel } from "./panel.js";
import { ROOT_CLASS, STYLES } from "./styles.js";

const PAGE_ID = "live-builder";
const PANEL_ID = "live-builder";

function withStyles(container, mount) {
  const style = document.createElement("style");
  style.textContent = STYLES;
  container.append(style);
  const dispose = mount();
  return () => {
    dispose();
    style.remove();
  };
}

function mountPage(container, panelsSupported) {
  const page = document.createElement("section");
  page.className = `${ROOT_CLASS} ${ROOT_CLASS}__page`;
  const title = document.createElement("h1");
  title.textContent = "Live Builder";
  const body = document.createElement("p");
  if (panelsSupported) {
    body.textContent =
      "Open a conversation and choose the Live Builder tab beside the chat. It previews the app the agent serves on port 12000: pick an element, describe the change, and the agent edits the file and line it came from.";
  } else {
    body.setAttribute("role", "alert");
    body.textContent =
      "This version of Agent Canvas cannot show App panels beside the chat. Update Agent Canvas to use Live Builder.";
  }
  page.append(title, body);
  container.append(page);
  return () => page.remove();
}

export function activate(host) {
  if (host.apiVersion !== "1") {
    throw new Error(`Live Builder requires Canvas host API 1, received ${host.apiVersion}.`);
  }
  const panelsSupported = typeof host.registerConversationPanel === "function";
  const disposers = [
    host.registerPage(PAGE_ID, ({ container }) =>
      withStyles(container, () => mountPage(container, panelsSupported))),
  ];
  if (panelsSupported) {
    disposers.push(host.registerConversationPanel({
      id: PANEL_ID,
      title: "Live Builder",
      mount: (context) => withStyles(context.container, () => mountPanel(host, context)),
    }));
  }
  return () => {
    for (const dispose of disposers.reverse()) dispose();
  };
}
