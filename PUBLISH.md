# 🚀 Publishing & Hosting Guide

This guide explains how to publish the `soupz-cli` package and host the landing page and docs on Vercel.

## 1. NPM Publishing (The CLI)

The CLI allows users to run `npx soupz-cli` to start the local daemon.

### Prerequisites
- An active account on [npmjs.com](https://www.npmjs.com/)
- Logged in via terminal: `npm login`

### Steps to Publish
1. **Root Directory:** Ensure you are in the `soupz/cli` project root.
2. **Version Check:** Update `"version"` in `package.json` if you've made changes.
3. **Publish:**
   ```bash
   npm publish --access public
   ```
4. **Test:** In a separate terminal, try running:
   ```bash
   npx soupz-cli
   ```

---

## 2. Vercel hosting

The CLI serves the dashboard. The root prepack hook runs `npm run build:dashboard` to bundle it before publication.

### Prerequisites
- [Vercel CLI](https://vercel.com/cli) installed or a Vercel account linked to GitHub.

### Setup (Manual UI)
1. Go to [Vercel Dashboard](https://vercel.com/dashboard).
2. Click **Add New** > **Project**.
3. Import the [`Soham-Prajapati/soupz-cli`](https://github.com/Soham-Prajapati/soupz-cli) repository.
4. **Root Directory:** Select `packages/dashboard`.
5. **Framework Preset:** Vite.
6. No Supabase configuration is required for the public site.
7. Click **Deploy**.

---

## 3. Post-Publish Checklist
- [ ] Run `npx soupz-cli` on your local machine to verify the daemon starts.
- [ ] Verify the Vercel site explains how to start the CLI and the printed localhost address opens the dashboard.
- [ ] Verify the file explorer auto-loads your local files.
