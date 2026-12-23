// The page of a team invite link (ADR 048), served by the sync server at `/join/`. The
// invite's token is the URL's fragment, which the browser never sends: the page sends it
// itself, to ask what the invite is. Joining happens in the app.

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../index.css";
import { JoinPage } from "./JoinPage";

document.documentElement.classList.add("clean");
const dark = window.matchMedia("(prefers-color-scheme: dark)");
const follow = () => document.documentElement.classList.toggle("dark", dark.matches);
follow();
dark.addEventListener("change", follow);

const root = document.getElementById("root");
if (!root) throw new Error("#root element missing from join.html");

createRoot(root).render(
  <StrictMode>
    <JoinPage
      token={decodeURIComponent(window.location.hash.slice(1)).trim()}
      link={window.location.href}
    />
  </StrictMode>,
);
