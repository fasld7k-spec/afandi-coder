<div align="center">

<a href="https://sayedafandy.com/"><img src="./docs/logo.png" alt="Afandi Coder logo" width="120"></a>

# Afandi Coder

### أفندي كودر · مكتب كامل من وكلاء الذكاء الاصطناعي على جهازك

**Run an office of AI agents on your own computer, with the subscriptions you already pay for.**

Free · Open source · Local-first · English, العربية and 9 more languages

<p>
  <a href="https://sayedafandy.com/"><img alt="Website: sayedafandy.com" src="https://img.shields.io/badge/website-sayedafandy.com-6E1423?style=for-the-badge"></a>
</p>
<p>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-F4D35E.svg?style=flat-square&labelColor=6E1423"></a>
  <a href="./CHANGELOG.md"><img alt="Version 0.6.0" src="https://img.shields.io/badge/version-0.6.0-F4D35E.svg?style=flat-square&labelColor=6E1423"></a>
  <img alt="Platforms: Windows, macOS, Linux" src="https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-F4F1EA.svg?style=flat-square&labelColor=6E1423">
  <img alt="11 languages" src="https://img.shields.io/badge/languages-11-F4D35E.svg?style=flat-square&labelColor=6E1423">
  <img alt="Built with Electron, React and TypeScript" src="https://img.shields.io/badge/built%20with-Electron%20%C2%B7%20React%20%C2%B7%20TypeScript-F4F1EA.svg?style=flat-square&labelColor=6E1423">
</p>

<p>
  <a href="#-what-it-is">What it is</a> ·
  <a href="#-features">Features</a> ·
  <a href="#-screenshots">Screenshots</a> ·
  <a href="#-quick-start">Quick start</a> ·
  <a href="#-how-it-works">How it works</a> ·
  <a href="#-بالعربي">بالعربي</a> ·
  <a href="#-author">Author</a>
</p>

<img src="./docs/screenshots/en/floor.png" alt="Afandi Coder: the office floor with the team at their desks, the views on the left and the order line to the manager at the bottom" width="100%">

<sub>Created by <b>م.سيد أفندي (Eng. Sayed Afandy)</b> · <a href="https://sayedafandy.com/">sayedafandy.com</a></sub>

</div>

---

## ✨ What it is

**Afandi Coder** is a desktop app that turns the AI tools you already use into a team you can watch.
You hire agents, give each one a role, a face and a model, and hand them work in plain words:
research, writing, analysis, planning, support, operations, and code. They plan it, do it and
report back, while you see every one of them at their desk.

| | |
|---|---|
| 💳 **Your subscriptions** | Each agent runs the real CLI you already use (Claude Code, Codex, Gemini and more), signed in with your own plan. No extra model fees, nothing resold. |
| 💻 **Your computer** | Agents, memory and tasks are plain files in a folder you choose. Open them, back them up or delete them. Nothing is sent anywhere by the app itself. |
| 🧑‍💼 **One manager to talk to** | The manager (named *Michael* by default; rename him to anything) takes your request, splits it and hands each piece to the right agent. |
| 🌍 **Your language** | The whole interface is translated into 11 languages, with full right-to-left Arabic, including the terminals. |

## 🚀 Features

- **A live office floor.** Every agent sits at a desk, walks to meetings and shows what it is doing.
- **Real terminals.** Each agent is the real CLI in its own terminal. Watch it, steer it with a note, or stop it after the current step.
- **Chat and group chat.** Talk to any agent or to the whole team, WhatsApp style, with questions the manager needs you to answer.
- **Task board.** Cards move through *to do*, *in progress*, *blocked* and *done*, each with its owner. Filter by project, agent or priority.
- **Team view.** Every employee's state, projects, engine and model in one table.
- **Inbox.** Questions, approvals, reviews and alerts in one place, sorted by priority.
- **Projects and teams.** Group agents into projects, each with its own folder and test machine.
- **Meetings.** The team meets in the boardroom, a secretary takes the minutes.
- **Keys and integrations.** Save an API key once, encrypted, and give it to the agents that need it.
- **MCP servers and skills.** Add tools to any agent from the catalog or by hand.
- **Guard rails.** A circuit breaker for loops, error storms and runaway spend, plus a token cap per agent and a savings mode.
- **Local models.** Ollama, LM Studio and vLLM through OpenCode, Crush, Pi and Qwen.

### Supported engines

<p>
  <a href="https://docs.claude.com/en/docs/claude-code"><kbd>Claude Code</kbd></a>
  <a href="https://github.com/openai/codex"><kbd>Codex</kbd></a>
  <a href="https://github.com/google-gemini/gemini-cli"><kbd>Gemini CLI</kbd></a>
  <a href="https://antigravity.google/docs/cli-overview"><kbd>Antigravity</kbd></a>
  <a href="https://x.ai/cli"><kbd>Grok</kbd></a>
  <a href="https://www.kimi.com/code"><kbd>Kimi Code</kbd></a>
  <a href="https://github.com/QwenLM/qwen-code"><kbd>Qwen</kbd></a>
  <a href="https://opencode.ai/docs"><kbd>OpenCode</kbd></a>
  <a href="https://github.com/charmbracelet/crush"><kbd>Crush</kbd></a>
  <a href="https://pi.dev/docs/latest"><kbd>Pi</kbd></a>
  <a href="https://docs.github.com/copilot/concepts/agents/about-copilot-cli"><kbd>GitHub Copilot</kbd></a>
  <a href="https://cursor.com/docs/cli/install"><kbd>Cursor</kbd></a>
  <kbd>+ any command of your own</kbd>
</p>

Each agent picks its own engine, so one office can mix them. A missing CLI shows as a card in the
agent's terminal: **Install** runs the installer, you sign in inside the app, and the agent starts.

## 🖼️ Screenshots

| | English | العربية | Español |
|---|:---:|:---:|:---:|
| **Office** | <img src="./docs/screenshots/en/floor.png" alt="Office, English" width="100%"> | <img src="./docs/screenshots/ar/floor.png" alt="المكتب بالعربي" width="100%"> | <img src="./docs/screenshots/es/floor.png" alt="Oficina, español" width="100%"> |
| **Chat** | <img src="./docs/screenshots/en/chat.png" alt="Chat, English" width="100%"> | <img src="./docs/screenshots/ar/chat.png" alt="الشات بالعربي" width="100%"> | <img src="./docs/screenshots/es/chat.png" alt="Chat, español" width="100%"> |
| **Task board** | <img src="./docs/screenshots/en/board.png" alt="Task board, English" width="100%"> | <img src="./docs/screenshots/ar/board.png" alt="لوحة المهام بالعربي" width="100%"> | <img src="./docs/screenshots/es/board.png" alt="Tablero, español" width="100%"> |
| **Team** | <img src="./docs/screenshots/en/fleet.png" alt="Team, English" width="100%"> | <img src="./docs/screenshots/ar/fleet.png" alt="الفريق بالعربي" width="100%"> | <img src="./docs/screenshots/es/fleet.png" alt="Equipo, español" width="100%"> |

<sub>Languages: English, العربية, Español, Français, Deutsch, Italiano, Português (BR), Türkçe, 日本語, 한국어, 简体中文.</sub>

## ⚡ Quick start

Releases ship as source code: you build the app yourself in a few minutes.

**You need**

- Windows 10/11, macOS 12+ or a modern Linux desktop
- **Node 22** (Node 20 works too; `nvm use` reads `.nvmrc`)
- A C/C++ toolchain for `node-pty`: *Build Tools* on Windows, `xcode-select --install` on macOS
- At least one engine CLI from the list above, signed in

**Run it**

```bash
git clone https://github.com/fasld7k-spec/afandi-coder.git
cd afandi-coder
npm install        # also rebuilds the native modules for Electron
npm run dev        # starts the app
```

The first run walks you through setup, then you land on the office floor with the manager at his desk.

**Make an app you can keep**

```bash
npm run dist       # current OS, or: dist:win · dist:mac · dist:linux
```

The result is not signed: Windows may ask for **More info → Run anyway**, macOS for **right click → Open**.

## 🧠 How it works

```
  you ──►  the manager  ──► assigns · routes · asks you only when it matters
                 │
       ┌─────────┼─────────┐
       ▼         ▼         ▼
    agent A ◄─► agent B ◄─► agent C      each: a real CLI process + memory + mailbox
       └─────────┴─────────┘
  shared hive: memory · mailboxes · task board · event log   (plain files, local git)
```

1. **Every agent is a real terminal process** with its own folder, memory and mailbox, and a character at a desk.
2. **Agents talk through the hive**, a local git repository of plain files: an agent writes to its `outbox/`, the app delivers to the recipient's `inbox/`.
3. **The manager runs the floor.** He handles routine requests himself and asks you only about what needs you: spend, deletions, a change of scope.
4. **Guard rails** watch every agent for loops, error storms and runaway spend.

More detail: [`HIVE.md`](./HIVE.md) · [`SPEC.md`](./SPEC.md) · [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) · [`DESIGN.md`](./DESIGN.md)

## 🔒 Privacy

The app sends no analytics. Agent activity and token counts stay on your computer for the
dashboard. The engines and integrations you configure talk to their own services. See
[`TELEMETRY.md`](./TELEMETRY.md) and [`SECURITY.md`](./SECURITY.md).

---

<div dir="rtl" align="right">

## 🇪🇬 بالعربي

**أفندي كودر** برنامج مجاني ومفتوح المصدر بيحوّل أدوات الذكاء الاصطناعي اللي عندك بالفعل لفريق شغل
حقيقي تقدر تشوفه قدامك. توظّف وكلاء، تدّي كل واحد دور واسم وموديل، وتطلب منهم الشغل بكلامك العادي:
بحث، كتابة، تحليل، تخطيط، دعم، وبرمجة. هما يخططوا وينفذوا ويرجعولك بالنتيجة، وانت شايف كل واحد
فيهم على مكتبه.

- **باشتراكاتك انت:** كل وكيل بيشتغل بأداة الذكاء الاصطناعي اللي انت مشترك فيها (Claude Code وCodex وGemini وغيرهم)، من غير أي رسوم إضافية.
- **على جهازك انت:** الوكلاء والذاكرة والمهام ملفات عادية في فولدر تختاره، والبرنامج نفسه مبيبعتش أي بيانات.
- **مدير واحد تكلمه:** المدير ياخد طلبك ويقسمه ويوزعه على الوكيل المناسب، ويرجعلك بس في القرارات المهمة.
- **عربي بالكامل:** الواجهة كلها بالعربي ومن اليمين للشمال، حتى الطرفيات.

**التشغيل:** نزّل Node 22، وبعدين:

<div dir="ltr" align="left">

```bash
git clone https://github.com/fasld7k-spec/afandi-coder.git
cd afandi-coder
npm install
npm run dev
```

</div>

للتواصل والدعم: [sayedafandy.com](https://sayedafandy.com/)

</div>

---

## 👤 Author

<table>
  <tr>
    <td width="96"><a href="https://sayedafandy.com/"><img src="./docs/logo.png" alt="Afandi Coder" width="80"></a></td>
    <td>
      <b>م.سيد أفندي · Eng. Sayed Afandy</b><br>
      Creator and maintainer of Afandi Coder.<br>
      🌐 <a href="https://sayedafandy.com/">sayedafandy.com</a>
    </td>
  </tr>
</table>

Questions, ideas or business enquiries: through [sayedafandy.com](https://sayedafandy.com/).
Bugs and feature requests: [open an issue](https://github.com/fasld7k-spec/afandi-coder/issues).
Contributions are welcome: start with [`CONTRIBUTING.md`](./CONTRIBUTING.md).

## 📜 License and credit

**© 2026 م.سيد أفندي (Sayed Afandy) · [sayedafandy.com](https://sayedafandy.com/)**

Afandi Coder is free and open source under the [MIT licence](./LICENSE). You may use, change and
share it. In return:

- keep the copyright lines in [`LICENSE`](./LICENSE) and the [`NOTICE`](./NOTICE) file in every copy or fork;
- do not present the work as your own, and give a fork its own name;
- to cite the project, use [`CITATION.cff`](./CITATION.cff). Authors are listed in [`AUTHORS.md`](./AUTHORS.md).

Bundled pictures, fonts and sounds keep their own licences: see
[`THIRD-PARTY-NOTICES.md`](./THIRD-PARTY-NOTICES.md). Office pictures by [LimeZu](https://limezu.itch.io/).
Afandi Coder is not affiliated with NBC's *The Office*.

<div align="center">
<sub>Made with ❤️ in Egypt by <a href="https://sayedafandy.com/">م.سيد أفندي</a></sub>
</div>
