import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { LoginPage } from "@/components/login-page";
import "./index.css";

const login_root = document.getElementById("wx-login-root");
if (login_root) {
  createRoot(login_root).render(
    <StrictMode>
      <LoginPage />
    </StrictMode>,
  );
}
