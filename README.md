# Blue Bolt 3D - Website Administration Guide

This repository hosts the public deployment for the Blue Bolt 3D rapid manufacturing intake portal. The site architecture uses a data-driven layout, completely decoupling the text copy from the HTML layout via an external JSON configuration file.

---

## 🛠️ How to Make Text Edits

All page copy now lives directly in `index.html` (it used to load from `content.json`, which hid the text from Google and link previews). To change wording, turnaround, materials or FAQ answers:

1. Open `index.html` and edit the text inside the relevant section (`#what-we-make`, `#how-it-works`, `#services`, `#portfolio`, `#faq`, `#contact`).
2. Update the `<meta name="description">` near the top if the main pitch changes.
3. Use the **Live Server** extension in VS Code to preview before pushing.

Images live in `assets/images/` as compressed JPGs (~1200 px wide). Keep new photos under ~300 KB so the page stays fast.

---

## 🚀 Pushing Changes to the Live Website

Once you have verified your file edits or added new asset photographs to your project directory, open your VS Code terminal and execute the following deployment sequence:

```bash
# 1. Stage all new files and modified codebase changes
git add .

# 2. Lock in your save point with a descriptive update message
git commit -m "update: documentation refresh and text tweaks"

# 3. Stream the updates live to the GitHub Pages production server
git push