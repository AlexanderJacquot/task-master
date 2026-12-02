// The page of a board share link (ADR 046), served by the sync server at `/b/`. The link's
// token is the URL's fragment, which the browser never sends: the page sends it itself.

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../index.css";
import { GuestBoard } from "./GuestBoard";

// The app's clean look; dark follows the system (GuestBoard).
document.documentElement.classList.add("clean");

const root = document.getElementById("root");
if (!root) throw new Error("#root element missing from guest.html");

const token = decodeURIComponent(window.location.hash.slice(1)).trim();

createRoot(root).render(
  <StrictMode>
    {token ? (
      <GuestBoard token={token} />
    ) : (
      <main className="flex h-dvh items-center justify-center bg-canvas p-8 text-center text-ink-2">
        <p>This link is incomplete: copy the whole link you were sent, including what follows #.</p>
      </main>
    )}
  </StrictMode>,
);
