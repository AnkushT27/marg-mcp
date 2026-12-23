(() => {
  // Mobile menu toggle
  const menuBtn = document.getElementById("menu-btn");
  const mobileMenu = document.getElementById("mobile-menu");
  if (menuBtn && mobileMenu) {
    menuBtn.addEventListener("click", () => {
      const open = !mobileMenu.hidden;
      mobileMenu.hidden = open;
      menuBtn.setAttribute("aria-expanded", String(!open));
    });
    mobileMenu.querySelectorAll("a").forEach((a) => {
      a.addEventListener("click", () => {
        mobileMenu.hidden = true;
        menuBtn.setAttribute("aria-expanded", "false");
      });
    });
  }

  // Hero inspector tabs
  const inspectorData = {
    expiry: {
      prompt: "Audit batches expiring in the next 60 days and show cost value at risk.",
      call: 'get_expiry_report({ "days_ahead": 60, "include_expired": true })',
      response: `{
  "asOfDate": "2026-12-23",
  "windowDays": 60,
  "buckets": {
    "expired": { "count": 2, "stockQty": 145, "costValue": 11240.00 },
    "days_0_30": { "count": 4, "stockQty": 380, "costValue": 29410.50 },
    "days_31_60": { "count": 6, "stockQty": 610, "costValue": 48920.00 }
  },
  "rows": [
    {
      "productCode": "P001",
      "productName": "DOLO 650 TAB 15S",
      "batchNo": "DL2501",
      "expiryDate": "2027-01-10",
      "daysToExpiry": 18,
      "bucket": "days_0_30",
      "stockQty": 120,
      "costValue": 2520.00
    }
  ]
}`
    },
    outstandings: {
      prompt: "Which chemists on the South Delhi route have overdue bills above 30 days?",
      call: 'get_party_outstandings({ "route": "South Delhi", "overdue_only": true })',
      response: `{
  "totalPendingBills": 7,
  "totalOutstanding": 184620.00,
  "aging": {
    "days_0_30": 42100.00,
    "days_31_60": 68450.00,
    "days_61_90": 49870.00,
    "days_90_plus": 24200.00
  },
  "topParties": [
    {
      "partyCode": "C104",
      "partyName": "SHARMA MEDICOS",
      "route": "South Delhi",
      "overdueBills": 3,
      "balance": 74070.00
    }
  ]
}`
    },
    order: {
      prompt: "Preview a sales order for Sharma Medicos: 20 strips Dolo 650 and 10 boxes Azithral 500.",
      call: 'create_order({ "party_code": "C104", "order_type": "sales", "idempotency_key": "ord-c104-20261223-01", "preview": true, "items": [...] })',
      response: `{
  "status": "preview",
  "mode": "local",
  "idempotencyKey": "ord-c104-20261223-01",
  "partyCode": "C104",
  "partyName": "SHARMA MEDICOS",
  "lineCount": 2,
  "estimatedTotal": 1684.00,
  "replayed": false,
  "note": "Dry-run preview only. Set preview=false with MARG_ALLOW_WRITES=true to commit."
}`
    }
  };

  const itabs = document.querySelectorAll(".itab");
  const promptEl = document.getElementById("insp-prompt");
  const callEl = document.getElementById("insp-call");
  const respEl = document.getElementById("insp-resp");
  itabs.forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.insp;
      const d = inspectorData[key];
      if (!d) return;
      itabs.forEach((b) => {
        b.classList.toggle("active", b === btn);
        b.setAttribute("aria-selected", String(b === btn));
      });
      if (promptEl) promptEl.textContent = d.prompt;
      if (callEl) callEl.textContent = d.call;
      if (respEl) respEl.textContent = d.response;
    });
  });

  // Primary Setup Mode Tabs
  const modeTabs = document.querySelectorAll(".mode-tab");
  const modePanels = document.querySelectorAll(".setup-panel");
  modeTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      const target = tab.dataset.mode;
      modeTabs.forEach((t) => {
        t.classList.toggle("active", t === tab);
        t.setAttribute("aria-selected", String(t === tab));
      });
      modePanels.forEach((p) => {
        p.hidden = p.id !== "panel-" + target;
      });
    });
  });

  // Client Sub-Tabs (Claude Desktop / Cursor / ChatGPT) inside each mode panel
  const configs = {
    local: {
      claude: {
        note: "File: ~/Library/Application Support/Claude/claude_desktop_config.json (macOS) or %APPDATA%\\Claude\\claude_desktop_config.json (Windows)",
        code: `{
  "mcpServers": {
    "marg-erp": {
      "command": "npx",
      "args": ["-y", "marg-mcp"],
      "env": {
        "MARG_MODE": "local",
        "MARG_DATA_DIR": "C:\\MargERP\\Data",
        "MARG_ALLOW_WRITES": "false"
      }
    }
  }
}`
      },
      cursor: {
        note: "File: ~/.cursor/mcp.json (global) or .cursor/mcp.json (workspace)",
        code: `{
  "mcpServers": {
    "marg-erp": {
      "command": "npx",
      "args": ["-y", "marg-mcp"],
      "env": {
        "MARG_MODE": "local",
        "MARG_DATA_DIR": "/path/to/MargERP/CompanyData",
        "MARG_COMPANY_SUBDIR": "PHARMA26",
        "MARG_ALLOW_WRITES": "false"
      }
    }
  }
}`
      },
      chatgpt: {
        note: "ChatGPT Desktop / MCP CLI (stdio transport): run marg-mcp with local DBF environment variables",
        code: `MARG_MODE=local \\
MARG_DATA_DIR="/path/to/MargERP/CompanyData" \\
MARG_ALLOW_WRITES=false \\
npx -y marg-mcp`
      }
    },
    cloud: {
      claude: {
        note: "File: ~/Library/Application Support/Claude/claude_desktop_config.json (macOS) or %APPDATA%\\Claude\\claude_desktop_config.json (Windows)",
        code: `{
  "mcpServers": {
    "marg-erp": {
      "command": "npx",
      "args": ["-y", "marg-mcp"],
      "env": {
        "MARG_MODE": "cloud",
        "MARG_COMPANY_CODE": "YOUR_COMPANY_CODE",
        "MARG_ID": "YOUR_MARG_ID",
        "MARG_DECRYPTION_KEY": "YOUR_128BIT_KEY",
        "MARG_ALLOW_WRITES": "false"
      }
    }
  }
}`
      },
      cursor: {
        note: "File: ~/.cursor/mcp.json (global) or .cursor/mcp.json (workspace)",
        code: `{
  "mcpServers": {
    "marg-erp": {
      "command": "npx",
      "args": ["-y", "marg-mcp"],
      "env": {
        "MARG_MODE": "cloud",
        "MARG_COMPANY_CODE": "YOUR_COMPANY_CODE",
        "MARG_ID": "YOUR_MARG_ID",
        "MARG_DECRYPTION_KEY": "YOUR_128BIT_KEY",
        "MARG_ALLOW_WRITES": "false"
      }
    }
  }
}`
      },
      chatgpt: {
        note: "ChatGPT Desktop / MCP CLI (stdio transport): uses pure Node.js AES-128-CBC + DEFLATE decryption with zero Windows DLLs",
        code: `MARG_MODE=cloud \\
MARG_COMPANY_CODE="YOUR_COMPANY_CODE" \\
MARG_ID="YOUR_MARG_ID" \\
MARG_DECRYPTION_KEY="YOUR_128BIT_KEY" \\
MARG_ALLOW_WRITES=false \\
npx -y marg-mcp`
      }
    }
  };

  document.querySelectorAll(".client-tabs").forEach((group) => {
    const mode = group.dataset.for;
    const codeEl = document.getElementById("code-" + mode);
    const noteEl = document.getElementById("note-" + mode);
    group.querySelectorAll(".client-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const client = btn.dataset.client;
        const entry = configs[mode] && configs[mode][client];
        if (!entry) return;
        group.querySelectorAll(".client-tab").forEach((b) => {
          b.classList.toggle("active", b === btn);
          b.setAttribute("aria-selected", String(b === btn));
        });
        if (codeEl) codeEl.textContent = entry.code;
        if (noteEl) noteEl.textContent = entry.note;
      });
    });
  });

  // Copy buttons
  document.querySelectorAll(".copy-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const targetId = btn.dataset.copy;
      const el = document.getElementById(targetId);
      if (!el) return;
      try {
        await navigator.clipboard.writeText(el.textContent || "");
        const prev = btn.textContent;
        btn.textContent = "Copied";
        setTimeout(() => { btn.textContent = prev; }, 1600);
      } catch {
        btn.textContent = "Select & copy";
      }
    });
  });
})();
