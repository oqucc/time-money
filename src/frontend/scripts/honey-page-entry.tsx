// Отдельная страница «Медового боя» для пробы вне сайта (собирается scripts/honey-page.mjs).
import { createRoot } from "react-dom/client";
import { HoneyPractice } from "../src/components/honey/HoneyPractice";

createRoot(document.getElementById("root")!).render(<HoneyPractice />);
