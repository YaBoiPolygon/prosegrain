import React from "react";
import { createRoot } from "react-dom/client";
import "./fonts.css";
import "./styles.css";
import { App } from "./App";

for (const face of ["Besley Variable", "Schibsted Grotesk Variable"]) {
  void document.fonts.load(`1em "${face}"`, "aš").catch(() => {});
}

const el = document.getElementById("root");
if (el) {
  createRoot(el).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}
