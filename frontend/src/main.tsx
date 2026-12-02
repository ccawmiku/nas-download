import { createRoot } from "react-dom/client";
import { App } from "./App";
import { savedTheme } from "./ui/ThemeControl";
import "./styles.css";

document.documentElement.dataset.theme = savedTheme();
createRoot(document.getElementById("root")!).render(<App />);
