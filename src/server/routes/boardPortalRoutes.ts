import express from "express";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import { ensureBestuurDocumentPdf } from "../organizationDocService.js";
import { validateUploadedFileOnDisk } from "../uploadValidation.js";
import type { ServerRouteContext } from "../serverContext.js";

export function createBoardPortalRouter(ctx: ServerRouteContext): express.Router {
  const router = express.Router();
  const {
    getDb,
    saveDb,
    upload,
    requireAuth,
    requireTreasurerOrAdmin,
    requireSecretaryOrAdmin,
    requireChairmanOrAdmin,
    requireBoardOrAdmin,
    getSafeUserWithMembership,
  } = ctx;

  // ==========================================
  // PENNINGMEESTER / TREASURER SUITE API
  // ==========================================

  // Full Treasurer Dataset Endpoint
  router.get("/api/treasurer/data", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const accounts = db.treasurerAccounts || [];
    const invoices = db.treasurerInvoices || [];
    const afdrachten = db.treasurerAfdrachten || [];
    const budget = db.treasurerBudget || [];
    const kascommissie = db.treasurerKascommissie || {};
    const settings = db.treasurerSettings || { fourEyesThreshold: 250, wbtrCompliant: false, anbiStatusActive: false };
    const membershipSettings = db.membershipSettings || { amount: 12.00, enabled: true };
    const donations = Array.isArray(db.donations) ? db.donations : [];
    const members = (db.users || []).map((u: any) => getSafeUserWithMembership(u));

    const totalLiquidity = accounts.reduce((sum: number, a: any) => sum + (Number(a.balance) || 0), 0);
    const lopendAcc = accounts.find((a: any) => a.type === "lopend");
    const spaarAcc = accounts.find((a: any) => a.type === "spaar");
    const fractieAcc = accounts.find((a: any) => a.type === "fractie");
    const kasAcc = accounts.find((a: any) => a.type === "kas");

    const pendingInvoices = invoices.filter((inv: any) => inv.status === "pending_approval");
    const pendingInvoicesAmount = pendingInvoices.reduce((sum: number, inv: any) => sum + (Number(inv.amount) || 0), 0);
    const fourEyesWaiting = invoices.filter((inv: any) => inv.requiresFourEyes && inv.status === "pending_approval");

    const paidMembers = members.filter((m: any) => m.billingStatus === "paid");
    const totalContributieRevenue = paidMembers.reduce((sum: number, m: any) => sum + (Number(m.paidAmount) || Number(membershipSettings.amount) || 12), 0);
    const totalDonationsAmount = donations.reduce((sum: number, d: any) => sum + (Number(d.amount) || 0), 0);

    res.json({
      accounts,
      invoices,
      afdrachten,
      budget,
      kascommissie,
      settings,
      membershipSettings,
      donations,
      members,
      stats: {
        totalLiquidity: Math.round(totalLiquidity * 100) / 100,
        lopendBalance: lopendAcc ? lopendAcc.balance : 0,
        spaarBalance: spaarAcc ? spaarAcc.balance : 0,
        fractieBalance: fractieAcc ? fractieAcc.balance : 0,
        kasBalance: kasAcc ? kasAcc.balance : 0,
        pendingInvoicesCount: pendingInvoices.length,
        pendingInvoicesAmount: Math.round(pendingInvoicesAmount * 100) / 100,
        fourEyesWaitingCount: fourEyesWaiting.length,
        totalMembersCount: members.length,
        paidMembersCount: paidMembers.length,
        pendingMembersCount: members.filter((m: any) => m.billingStatus === "pending" || !m.billingStatus).length,
        exemptMembersCount: members.filter((m: any) => m.billingStatus === "exempt" || m.role === "admin" || m.role === "penningmeester").length,
        totalContributieRevenue: Math.round(totalContributieRevenue * 100) / 100,
        totalDonationsAmount: Math.round(totalDonationsAmount * 100) / 100
      }
    });
  });

  // Invoices & Declaraties: Create
  router.post("/api/treasurer/invoices", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const { invoiceNumber, description, creditor, amount, date, category, accountId, receiptName, receiptUrl, notes } = req.body;
    if (!description || !creditor || amount === undefined) {
      return res.status(400).json({ error: "Omschrijving, crediteur en bedrag zijn verplicht" });
    }

    const db = getDb();
    if (!Array.isArray(db.treasurerInvoices)) db.treasurerInvoices = [];
    const threshold = db.treasurerSettings?.fourEyesThreshold || 250;
    const numAmount = Math.max(0, parseFloat(amount) || 0);
    const requiresFourEyes = numAmount >= threshold;

    const newInvoice = {
      id: `inv-${Date.now()}`,
      invoiceNumber: invoiceNumber ? String(invoiceNumber).trim() : `FACT-${new Date().getFullYear()}-${String(db.treasurerInvoices.length + 1).padStart(3, '0')}`,
      description: String(description).trim(),
      creditor: String(creditor).trim(),
      amount: numAmount,
      date: date || new Date().toISOString().split("T")[0],
      category: category || "Algemeen",
      accountId: accountId || "acc_lopend",
      receiptName: receiptName || "bon_bewijs.pdf",
      receiptUrl: receiptUrl || "",
      requiresFourEyes,
      status: "pending_approval",
      submittedBy: req.user.fullName || req.user.username,
      submittedAt: new Date().toISOString(),
      notes: notes || ""
    };

    db.treasurerInvoices.unshift(newInvoice);
    saveDb(db);
    res.status(201).json({ message: "Factuur/declaratie succesvol ingediend", invoice: newInvoice });
  });

  // Vierogenprincipe: 2e Goedkeuring
  router.patch("/api/treasurer/invoices/:id/approve", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const invoice = (db.treasurerInvoices || []).find((inv: any) => inv.id === req.params.id);
    if (!invoice) return res.status(404).json({ error: "Factuur niet gevonden" });

    invoice.status = "approved";
    invoice.approvedBy = `${req.user.fullName || req.user.username} (${req.user.role === 'admin' ? 'Voorzitter / Beheerder' : '2e Bestuurslid'})`;
    invoice.approvedAt = new Date().toISOString();
    saveDb(db);

    res.json({ message: "Factuur succesvol geaccordeerd volgens het vierogenprincipe", invoice });
  });

  // Factuur markeren als betaald
  router.patch("/api/treasurer/invoices/:id/pay", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const invoice = (db.treasurerInvoices || []).find((inv: any) => inv.id === req.params.id);
    if (!invoice) return res.status(404).json({ error: "Factuur niet gevonden" });

    const targetAccount = (db.treasurerAccounts || []).find((a: any) => a.id === invoice.accountId);
    if (targetAccount && invoice.status !== "paid") {
      targetAccount.balance = Math.round((targetAccount.balance - invoice.amount) * 100) / 100;
    }

    invoice.status = "paid";
    invoice.paidAt = new Date().toISOString();
    saveDb(db);

    res.json({ message: "Factuur als uitbetaald gemarkeerd en rekening bijgewerkt", invoice });
  });

  // Factuur verwijderen
  router.delete("/api/treasurer/invoices/:id", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const initialLen = (db.treasurerInvoices || []).length;
    db.treasurerInvoices = (db.treasurerInvoices || []).filter((inv: any) => inv.id !== req.params.id);
    if (db.treasurerInvoices.length === initialLen) {
      return res.status(404).json({ error: "Factuur niet gevonden" });
    }
    saveDb(db);
    res.json({ message: "Factuur succesvol verwijderd" });
  });

  // Bankrekening mutatie toevoegen
  router.post("/api/treasurer/accounts/:id/transaction", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const { amount, description, type } = req.body; // type: "deposit" | "withdrawal"
    const db = getDb();
    const account = (db.treasurerAccounts || []).find((a: any) => a.id === req.params.id);
    if (!account) return res.status(404).json({ error: "Rekening niet gevonden" });

    const numAmount = Math.max(0, parseFloat(amount) || 0);
    if (type === "withdrawal") {
      account.balance = Math.round((account.balance - numAmount) * 100) / 100;
    } else {
      account.balance = Math.round((account.balance + numAmount) * 100) / 100;
    }
    saveDb(db);

    res.json({ message: "Transactie verwerkt", account });
  });

  // Nieuwe bankrekening toevoegen
  router.post("/api/treasurer/accounts", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const { name, iban, type, institution, balance, description } = req.body;
    if (!name || !iban) return res.status(400).json({ error: "Rekeningnaam en IBAN zijn verplicht" });

    const db = getDb();
    if (!Array.isArray(db.treasurerAccounts)) db.treasurerAccounts = [];

    const newAccount = {
      id: `acc_${Date.now()}`,
      name: String(name).trim(),
      iban: String(iban).trim().toUpperCase(),
      type: type || "operationeel",
      institution: institution || "Rabobank Kop van Overijssel",
      balance: parseFloat(balance) || 0,
      description: description || ""
    };

    db.treasurerAccounts.push(newAccount);
    saveDb(db);
    res.status(201).json({ message: "Rekening succesvol toegevoegd", account: newAccount, accounts: db.treasurerAccounts });
  });

  // Bankrekening bewerken
  router.patch("/api/treasurer/accounts/:id", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const account = (db.treasurerAccounts || []).find((a: any) => a.id === req.params.id);
    if (!account) return res.status(404).json({ error: "Rekening niet gevonden" });

    const { name, iban, type, institution, balance, description } = req.body;
    if (name !== undefined) account.name = String(name).trim();
    if (iban !== undefined) account.iban = String(iban).trim().toUpperCase();
    if (type !== undefined) account.type = type;
    if (institution !== undefined) account.institution = institution;
    if (balance !== undefined) account.balance = parseFloat(balance) || 0;
    if (description !== undefined) account.description = description;

    saveDb(db);
    res.json({ message: "Rekening succesvol bijgewerkt", account, accounts: db.treasurerAccounts });
  });

  // Bankrekening verwijderen
  router.delete("/api/treasurer/accounts/:id", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const initialLen = (db.treasurerAccounts || []).length;
    db.treasurerAccounts = (db.treasurerAccounts || []).filter((a: any) => a.id !== req.params.id);
    if (db.treasurerAccounts.length === initialLen) {
      return res.status(404).json({ error: "Rekening niet gevonden" });
    }
    saveDb(db);
    res.json({ message: "Rekening succesvol verwijderd", accounts: db.treasurerAccounts });
  });

  // Afdrachten politieke ambtsdragers
  router.post("/api/treasurer/afdrachten", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const { politicianName, roleTitle, mandateTerm, percentageOrAmount, remarks } = req.body;
    if (!politicianName) return res.status(400).json({ error: "Naam ambtsdrager is verplicht" });

    const db = getDb();
    if (!Array.isArray(db.treasurerAfdrachten)) db.treasurerAfdrachten = [];

    const newAfdracht = {
      id: `afd-${Date.now()}`,
      politicianName: String(politicianName).trim(),
      roleTitle: roleTitle || "Raadslid",
      mandateTerm: mandateTerm || "2022 - 2026",
      percentageOrAmount: percentageOrAmount || "€ 100,- per kwartaal",
      quarterDues: {
        "2026-Q1": { status: "pending", amount: 100, paidAt: null },
        "2026-Q2": { status: "pending", amount: 100, paidAt: null },
        "2026-Q3": { status: "pending", amount: 100, paidAt: null },
        "2026-Q4": { status: "pending", amount: 100, paidAt: null }
      },
      remarks: remarks || ""
    };

    db.treasurerAfdrachten.push(newAfdracht);
    saveDb(db);
    res.status(201).json({ message: "Ambtsdrager afdracht toegevoegd", afdracht: newAfdracht });
  });

  router.patch("/api/treasurer/afdrachten/:id", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const afdracht = (db.treasurerAfdrachten || []).find((a: any) => a.id === req.params.id);
    if (!afdracht) return res.status(404).json({ error: "Afdracht niet gevonden" });

    const { quarterKey, status, amount, politicianName, roleTitle, percentageOrAmount, remarks } = req.body;
    if (politicianName !== undefined) afdracht.politicianName = politicianName;
    if (roleTitle !== undefined) afdracht.roleTitle = roleTitle;
    if (percentageOrAmount !== undefined) afdracht.percentageOrAmount = percentageOrAmount;
    if (remarks !== undefined) afdracht.remarks = remarks;

    if (quarterKey && afdracht.quarterDues) {
      afdracht.quarterDues[quarterKey] = {
        status: status || "paid",
        amount: amount !== undefined ? parseFloat(amount) : (afdracht.quarterDues[quarterKey]?.amount || 100),
        paidAt: status === "paid" ? new Date().toISOString().split("T")[0] : null
      };
    }

    saveDb(db);
    res.json({ message: "Afdracht bijgewerkt", afdracht });
  });

  // Planning & Control: Begroting bijwerken
  router.patch("/api/treasurer/planning/budget", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const { budgetItems } = req.body;
    if (!Array.isArray(budgetItems)) return res.status(400).json({ error: "Ongeldige begrotingsposten" });

    const db = getDb();
    db.treasurerBudget = budgetItems;
    saveDb(db);
    res.json({ message: "Begroting succesvol bijgewerkt", budget: db.treasurerBudget });
  });

  // Kascommissie decharge & controle bijwerken
  router.patch("/api/treasurer/planning/kascommissie", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const { commissieLeden, lastAuditDate, nextAuditDate, dechargeStatus, dechargeAdvice, reportFileName } = req.body;
    const db = getDb();
    if (!db.treasurerKascommissie) db.treasurerKascommissie = {};

    if (commissieLeden) db.treasurerKascommissie.commissieLeden = commissieLeden;
    if (lastAuditDate) db.treasurerKascommissie.lastAuditDate = lastAuditDate;
    if (nextAuditDate) db.treasurerKascommissie.nextAuditDate = nextAuditDate;
    if (dechargeStatus) db.treasurerKascommissie.dechargeStatus = dechargeStatus;
    if (dechargeAdvice) db.treasurerKascommissie.dechargeAdvice = dechargeAdvice;
    if (reportFileName) db.treasurerKascommissie.reportFileName = reportFileName;

    saveDb(db);
    res.json({ message: "Kascommissiegegevens bijgewerkt", kascommissie: db.treasurerKascommissie });
  });

  // Penningmeester Instellingen (Vierogenprincipe drempel, WBTR & ANBI)
  router.patch("/api/treasurer/settings", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const { fourEyesThreshold, wbtrCompliant, anbiStatusActive, anbiRsin, kvkNumber, bankName } = req.body;
    const db = getDb();
    if (!db.treasurerSettings) db.treasurerSettings = {};

    if (fourEyesThreshold !== undefined) db.treasurerSettings.fourEyesThreshold = Math.max(0, parseFloat(fourEyesThreshold) || 250);
    if (wbtrCompliant !== undefined) db.treasurerSettings.wbtrCompliant = Boolean(wbtrCompliant);
    if (anbiStatusActive !== undefined) db.treasurerSettings.anbiStatusActive = Boolean(anbiStatusActive);
    if (anbiRsin !== undefined) db.treasurerSettings.anbiRsin = String(anbiRsin).trim();
    if (kvkNumber !== undefined) db.treasurerSettings.kvkNumber = String(kvkNumber).trim();
    if (bankName !== undefined) db.treasurerSettings.bankName = String(bankName).trim();
    db.treasurerSettings.lastReviewedAt = new Date().toISOString();

    saveDb(db);
    res.json({ message: "Penningmeester instellingen opgeslagen", settings: db.treasurerSettings });
  });

  // Handmatige gift/donatie conform Giftenreglement
  router.post("/api/treasurer/donations", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const { donorName, donorEmail, amount, message, paymentMethod } = req.body;
    if (!amount || parseFloat(amount) <= 0) {
      return res.status(400).json({ error: "Bedrag moet groter zijn dan nul" });
    }

    const db = getDb();
    if (!Array.isArray(db.donations)) db.donations = [];

    const newDonation = {
      id: `don_manual_${Date.now()}`,
      amount: parseFloat(amount),
      donorName: donorName ? String(donorName).trim() : "Anoniem (conform reglement)",
      donorEmail: donorEmail ? String(donorEmail).trim() : "",
      message: message ? String(message).trim() : "Handmatige registratie penningmeester",
      status: "completed",
      paymentMethod: paymentMethod || "bankoverschrijving",
      createdAt: new Date().toISOString()
    };

    db.donations.unshift(newDonation);

    // Also update lopende rekening
    const lopendAcc = (db.treasurerAccounts || []).find((a: any) => a.id === "acc_lopend");
    if (lopendAcc) {
      lopendAcc.balance = Math.round((lopendAcc.balance + newDonation.amount) * 100) / 100;
    }

    saveDb(db);
    res.status(201).json({ message: "Donatie succesvol geregistreerd in het giftenregister", donation: newDonation });
  });

  // Export Donaties (Giftenregister CSV)
  router.get("/api/treasurer/export/donations", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const donations = Array.isArray(db.donations) ? db.donations : [];

    const headers = ["ID", "Datum", "Gever", "Email", "Bedrag_EUR", "Status", "Wpp_Toetsing"];
    const rows = donations.map((d: any) => {
      const isAboveLimit = d.amount >= 1000;
      const wppStatus = isAboveLimit ? "Publicatieplicht_Jaarverslag" : "Regulier";
      return [
        `"${d.id || ""}"`,
        `"${(d.createdAt || "").split("T")[0]}"`,
        `"${(d.donorName || "Anoniem").replace(/"/g, '""')}"`,
        `"${(d.donorEmail || "").replace(/"/g, '""')}"`,
        (d.amount || 0).toFixed(2),
        `"${d.status || "completed"}"`,
        `"${wppStatus}"`
      ].join(",");
    });

    const csvContent = [headers.join(","), ...rows].join("\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="giftenregister_osl_${new Date().toISOString().split("T")[0]}.csv"`);
    res.send(csvContent);
  });

  // Export Contributieoverzicht CSV
  router.get("/api/treasurer/export/contributie", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const users = (db.users || []).map((u: any) => getSafeUserWithMembership(u));
    const defaultAmount = db.membershipSettings?.amount || 12;

    const headers = ["Lid_ID", "Volledige_Naam", "Gebruikersnaam", "Email", "Woonplaats", "Rol", "Contributie_Status", "Bedrag_EUR", "Betaaldatum", "Geldig_Tot"];
    const rows = users.map((u: any) => [
      `"${u.id || ""}"`,
      `"${(u.fullName || "").replace(/"/g, '""')}"`,
      `"${(u.username || "").replace(/"/g, '""')}"`,
      `"${(u.email || "").replace(/"/g, '""')}"`,
      `"${(u.city || "").replace(/"/g, '""')}"`,
      `"${u.role || "member"}"`,
      `"${u.billingStatus || "pending"}"`,
      (u.paidAmount !== undefined ? u.paidAmount : (u.billingStatus === "paid" ? defaultAmount : 0)).toFixed(2),
      `"${(u.paidAt || "").split("T")[0]}"`,
      `"${(u.paidUntil || "").split("T")[0]}"`
    ].join(","));

    const csvContent = [headers.join(","), ...rows].join("\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="contributielijst_osl_${new Date().toISOString().split("T")[0]}.csv"`);
    res.send(csvContent);
  });

  // ==========================================
  // SECRETARIS / SECRETARIAAT API ROUTES
  // (Conform Kennispunt Lokale Politieke Partijen)
  // ==========================================

  // Get all secretary dashboard data & consolidated stats
  router.get("/api/secretary/data", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    
    const contactMessages = db.contactMessages || [];
    const pendingMessages = contactMessages.filter((m: any) => m.status === "moet nog beantwoord worden").length;

    const belafspraken = db.belafspraken || [];
    const openAppointments = belafspraken.filter((b: any) => b.status === "ingepland").length;

    const documents = db.documents || [];
    const applications = db.applications || [];
    const pendingApplications = applications.filter((a: any) => !a.status || a.status === "nieuw" || a.status === "in_behandeling").length;

    const users = db.users || [];
    const actions = db.secretaryActions || [];
    const openActions = actions.filter((a: any) => a.status !== "voltooid").length;

    res.json({
      meetings: (db.secretaryMeetings || []).slice().sort((a: any, b: any) => new Date(b.date).getTime() - new Date(a.date).getTime()),
      actions: actions,
      compliance: db.secretaryCompliance || {},
      yearcycle: db.secretaryYearcycle || [],
      elections: db.secretaryElections || {},
      dailyBoard: db.chairmanDailyBoard || null,
      stats: {
        totalMessages: contactMessages.length,
        pendingMessages,
        totalAppointments: belafspraken.length,
        openAppointments,
        totalDocuments: documents.length,
        totalApplications: applications.length,
        pendingApplications,
        totalMembers: users.length,
        openActions,
        totalMeetings: (db.secretaryMeetings || []).length
      }
    });
  });

  // Meetings CRUD
  router.post("/api/secretary/meetings", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const { title, type, date, time, location, agenda, attachments } = req.body;
    if (!title || !title.trim()) return res.status(400).json({ error: "Titel van de vergadering is verplicht" });
    if (!date) return res.status(400).json({ error: "Datum is verplicht" });

    const db = getDb();
    if (!db.secretaryMeetings) db.secretaryMeetings = [];

    const newMeeting = {
      id: "meet-" + Date.now(),
      title: title.trim(),
      type: type || "Bestuursvergadering",
      date,
      time: time || "20:00 - 22:00",
      location: location || "Partijkantoor Steenwijk",
      status: "voorbereiding",
      agenda: Array.isArray(agenda) ? agenda : (agenda ? [agenda] : ["1. Opening & vaststelling agenda", "2. Mededelingen secretariaat", "3. Rondvraag & sluiting"]),
      minutes: "",
      decisions: [],
      attachments: Array.isArray(attachments) ? attachments : [],
      attendeesCount: 0,
      createdAt: new Date().toISOString()
    };

    db.secretaryMeetings.unshift(newMeeting);
    saveDb(db);
    res.status(201).json({ message: "Vergadering succesvol aangemaakt", meeting: newMeeting });
  });

  router.patch("/api/secretary/meetings/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const meeting = (db.secretaryMeetings || []).find((m: any) => m.id === req.params.id);
    if (!meeting) return res.status(404).json({ error: "Vergadering niet gevonden" });

    const { title, type, date, time, location, status, agenda, minutes, decisions, attachments, attendeesCount } = req.body;
    if (title !== undefined) meeting.title = title.trim();
    if (type !== undefined) meeting.type = type;
    if (date !== undefined) meeting.date = date;
    if (time !== undefined) meeting.time = time;
    if (location !== undefined) meeting.location = location;
    if (status !== undefined) meeting.status = status;
    if (agenda !== undefined) meeting.agenda = Array.isArray(agenda) ? agenda : meeting.agenda;
    if (minutes !== undefined) meeting.minutes = String(minutes);
    if (decisions !== undefined) meeting.decisions = Array.isArray(decisions) ? decisions : meeting.decisions;
    if (attachments !== undefined) meeting.attachments = Array.isArray(attachments) ? attachments : meeting.attachments;
    if (attendeesCount !== undefined) meeting.attendeesCount = Number(attendeesCount) || 0;

    meeting.updatedAt = new Date().toISOString();
    saveDb(db);
    res.json({ message: "Vergadering bijgewerkt", meeting });
  });

  router.delete("/api/secretary/meetings/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.secretaryMeetings = (db.secretaryMeetings || []).filter((m: any) => m.id !== req.params.id);
    saveDb(db);
    res.json({ message: "Vergadering verwijderd" });
  });

  // Action Items CRUD
  router.post("/api/secretary/actions", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const { title, meetingTitle, assignedTo, dueDate, priority, notes } = req.body;
    if (!title || !title.trim()) return res.status(400).json({ error: "Titel van actiepunt is verplicht" });

    const db = getDb();
    if (!db.secretaryActions) db.secretaryActions = [];

    const newAction = {
      id: "act-" + Date.now(),
      title: title.trim(),
      meetingTitle: meetingTitle?.trim() || "Regulier Secretariaat",
      assignedTo: assignedTo?.trim() || req.user.fullName || "Secretaris",
      dueDate: dueDate || new Date(Date.now() + 14 * 86400000).toISOString().split("T")[0],
      priority: priority || "normaal",
      status: "open",
      notes: notes?.trim() || "",
      createdAt: new Date().toISOString()
    };

    db.secretaryActions.unshift(newAction);
    saveDb(db);
    res.status(201).json({ message: "Actiepunt succesvol geregistreerd", action: newAction });
  });

  router.patch("/api/secretary/actions/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const action = (db.secretaryActions || []).find((a: any) => a.id === req.params.id);
    if (!action) return res.status(404).json({ error: "Actiepunt niet gevonden" });

    const { title, meetingTitle, assignedTo, dueDate, priority, status, notes } = req.body;
    if (title !== undefined) action.title = title.trim();
    if (meetingTitle !== undefined) action.meetingTitle = meetingTitle.trim();
    if (assignedTo !== undefined) action.assignedTo = assignedTo.trim();
    if (dueDate !== undefined) action.dueDate = dueDate;
    if (priority !== undefined) action.priority = priority;
    if (notes !== undefined) action.notes = String(notes);
    if (status !== undefined) {
      action.status = status;
      if (status === "voltooid") {
        action.completedAt = new Date().toISOString().split("T")[0];
      } else {
        action.completedAt = null;
      }
    }

    action.updatedAt = new Date().toISOString();
    saveDb(db);
    res.json({ message: "Actiepunt bijgewerkt", action });
  });

  router.delete("/api/secretary/actions/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.secretaryActions = (db.secretaryActions || []).filter((a: any) => a.id !== req.params.id);
    saveDb(db);
    res.json({ message: "Actiepunt verwijderd" });
  });

  // Compliance & Governance Update
  router.patch("/api/secretary/compliance", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.secretaryCompliance) db.secretaryCompliance = {};

    const { kvk, wbtr, ubo, avg, giftenreglement } = req.body;
    if (kvk) db.secretaryCompliance.kvk = { ...db.secretaryCompliance.kvk, ...kvk };
    if (wbtr) db.secretaryCompliance.wbtr = { ...db.secretaryCompliance.wbtr, ...wbtr };
    if (ubo) db.secretaryCompliance.ubo = { ...db.secretaryCompliance.ubo, ...ubo };
    if (avg) db.secretaryCompliance.avg = { ...db.secretaryCompliance.avg, ...avg };
    if (giftenreglement) db.secretaryCompliance.giftenreglement = { ...db.secretaryCompliance.giftenreglement, ...giftenreglement };

    db.secretaryCompliance.lastUpdated = new Date().toISOString();
    saveDb(db);
    res.json({ message: "Wettelijk compliance dossier succesvol bijgewerkt", compliance: db.secretaryCompliance });
  });

  // 1-Year Cycle Update
  router.patch("/api/secretary/yearcycle/:quarter", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.secretaryYearcycle) db.secretaryYearcycle = [];

    const item = db.secretaryYearcycle.find((y: any) => y.quarter === req.params.quarter);
    if (!item) return res.status(404).json({ error: "Kwartaal niet gevonden in jaarcyclus" });

    const { status, items, title } = req.body;
    if (status !== undefined) item.status = status;
    if (title !== undefined) item.title = title;
    if (Array.isArray(items)) item.items = items;

    saveDb(db);
    res.json({ message: "Bestuurlijke jaarcyclus bijgewerkt", yearcycle: db.secretaryYearcycle });
  });

  // Election Preparation Update
  router.patch("/api/secretary/elections", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.secretaryElections) db.secretaryElections = {};

    const { campaignEvaluation, programCommittee, candidateCommittee } = req.body;
    if (campaignEvaluation) db.secretaryElections.campaignEvaluation = { ...db.secretaryElections.campaignEvaluation, ...campaignEvaluation };
    if (programCommittee) db.secretaryElections.programCommittee = { ...db.secretaryElections.programCommittee, ...programCommittee };
    if (candidateCommittee) db.secretaryElections.candidateCommittee = { ...db.secretaryElections.candidateCommittee, ...candidateCommittee };

    saveDb(db);
    res.json({ message: "Verkiezingsvoorbereiding bijgewerkt", elections: db.secretaryElections });
  });

  // Export Action List CSV
  router.get("/api/secretary/export/actions", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const actions = db.secretaryActions || [];

    const headers = ["ID", "Titel", "Vergadering", "Verantwoordelijke", "Deadline", "Prioriteit", "Status", "Voltooid_Op", "Notities"];
    const rows = actions.map((a: any) => [
      `"${a.id || ""}"`,
      `"${(a.title || "").replace(/"/g, '""')}"`,
      `"${(a.meetingTitle || "").replace(/"/g, '""')}"`,
      `"${(a.assignedTo || "").replace(/"/g, '""')}"`,
      `"${a.dueDate || ""}"`,
      `"${a.priority || "normaal"}"`,
      `"${a.status || "open"}"`,
      `"${a.completedAt || ""}"`,
      `"${(a.notes || "").replace(/"/g, '""')}"`
    ].join(","));

    const csvContent = [headers.join(","), ...rows].join("\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="secretariaat_actielijst_${new Date().toISOString().split("T")[0]}.csv"`);
    res.send(csvContent);
  });

  // ==========================================
  // VOORZITTERPANEEL & BESTUURSLEIDING APIS
  // (Conform Kennispunt Lokale Politieke Partijen: 'Voorzitter politieke partij')
  // ==========================================

  // Get consolidated Chairman domain data
  router.get("/api/chairman/data", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    
    // Synchronize meetings with secretary meetings
    const meetings = db.secretaryMeetings || [];
    const fractieInterviews = db.chairmanFractieInterviews || [];
    const fractieStart = db.chairmanFractieStart || {};
    const tussenbalans = db.chairmanTussenbalans || {};
    const coffeeChats = db.chairmanCoffeeChats || [];
    const fractieAttendances = db.chairmanFractieAttendances || [];
    const committees = db.chairmanCommittees || [];
    const fourYearCycle = db.chairmanFourYearCycle || [];
    const integrity = db.chairmanIntegrity || {};
    const network = db.chairmanNetwork || {};
    const belafspraken = db.belafspraken || [];
    const fractieleden = db.fractieleden || [];
    const dailyBoard = db.chairmanDailyBoard || {
      partyName: "Onafhankelijk Steenwijkerland",
      boardTitle: "Bestuur",
      boardSubtitle: "Statutaire taakverdeling en wisselwerking binnen het dagelijks bestuur conform verenigingsrecht en de WBTR.",
      status: "Bestuur Compleet & Operationeel",
      chairman: {
        roleTitle: "Partijvoorzitter",
        name: "Sammy van Andel",
        description: "Leidt ALV en bestuursvergaderingen, bewaakt fractierelatie via 5 instrumenten, stuurt commissies aan en is het gezicht naar buiten.",
        email: "voorzitter@onafhankelijksteenwijkerland.nl",
        phone: "",
        panelNote: "U bevindt zich in het Voorzitterpaneel"
      },
      secretary: {
        roleTitle: "Secretaris",
        name: "Nog in te vullen",
        description: "Verantwoordelijk voor correspondentie, notulering ALV, ledenadministratie, KvK/WBTR-formaliteiten en het partijarchief.",
        email: "secretariaat@onafhankelijksteenwijkerland.nl",
        phone: "",
        panelNote: "Eigen beveiligd Secretarispaneel"
      },
      treasurer: {
        roleTitle: "Penningmeester",
        name: "Stef Mars",
        description: "Beheert begroting, kasboek, contributie-inning via Stripe/SEPA, giftenregister en verantwoording naar de kascommissie.",
        email: "penningmeester@onafhankelijksteenwijkerland.nl",
        phone: "",
        panelNote: "Eigen beveiligd Penningmeesterpaneel"
      },
      additionalMembers: []
    };

    const stats = {
      totalMeetings: meetings.length,
      upcomingMeetings: meetings.filter((m: any) => m.status === "gepland").length,
      completedInterviews: fractieInterviews.filter((i: any) => i.status === "afgerond").length,
      pendingInterviews: fractieInterviews.filter((i: any) => i.status === "gepland").length,
      activeCommittees: committees.filter((c: any) => c.status === "actief").length,
      coffeeChatsCount: coffeeChats.length,
      attendancesCount: fractieAttendances.length,
      communitySignalsCount: (network.communitySignals || []).length,
      unresolvedSignals: (network.communitySignals || []).filter((s: any) => !s.status?.toLowerCase().includes("afgehandeld")).length,
      integrityReportsCount: (integrity.reports || []).length,
      belafsprakenCount: belafspraken.length,
      currentYearInCycle: 3
    };

    res.json({
      meetings,
      fractieInterviews,
      fractieStart,
      tussenbalans,
      coffeeChats,
      fractieAttendances,
      committees,
      fourYearCycle,
      integrity,
      network,
      stats,
      fractieleden,
      dailyBoard
    });
  });

  // Public & Admin: Get Bestuur & Organisatie-informatie
  router.get("/api/public/bestuur", (req: any, res: any) => {
    const db = getDb();
    const board = db.chairmanDailyBoard || {};
    if (!board.boardTitle || board.boardTitle === "Dagelijks Bestuur Lijst van Andel" || board.boardTitle === "Dagelijks Bestuur Onafhankelijk Steenwijkerland") {
      board.boardTitle = "Bestuur";
    }
    if (board.organisatieDocs && Array.isArray(board.organisatieDocs)) {
      board.organisatieDocs = board.organisatieDocs.map((d: any) => {
        let fileUrl = d.fileUrl || "";
        if (fileUrl.startsWith("/uploads/")) {
          fileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(fileUrl))}`;
        }
        if ((!fileUrl || fileUrl === "#") && d.fileName) {
          fileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(d.fileName))}`;
        }
        return { ...d, fileUrl };
      });
    }
    res.json(board);
  });

  router.get("/api/bestuur", (req: any, res: any) => {
    const db = getDb();
    const board = db.chairmanDailyBoard || {};
    if (!board.boardTitle || board.boardTitle === "Dagelijks Bestuur Lijst van Andel" || board.boardTitle === "Dagelijks Bestuur Onafhankelijk Steenwijkerland") {
      board.boardTitle = "Bestuur";
    }
    if (board.organisatieDocs && Array.isArray(board.organisatieDocs)) {
      board.organisatieDocs = board.organisatieDocs.map((d: any) => {
        let fileUrl = d.fileUrl || "";
        if (fileUrl.startsWith("/uploads/")) {
          fileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(fileUrl))}`;
        }
        if ((!fileUrl || fileUrl === "#") && d.fileName) {
          fileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(d.fileName))}`;
        }
        return { ...d, fileUrl };
      });
    }
    res.json(board);
  });

  // Admin & Voorzitter: Board Member Image Upload
  router.post("/api/chairman/board-member/upload-image", requireAuth, requireBoardOrAdmin, upload.single("image"), (req: any, res: any) => {
    if (!req.file) {
      return res.status(400).json({ error: "Geen afbeelding geüpload" });
    }
    const validation = validateUploadedFileOnDisk(req.file.path, req.file.originalname, "image", true);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.reason || "Ongeldige afbeelding" });
    }
    const imageUrl = `/uploads/fractieleden/${req.file.filename}`;
    res.json({ success: true, imageUrl, filename: req.file.filename });
  });

  router.post("/api/admin/board-member/upload-image", requireAuth, requireBoardOrAdmin, upload.single("image"), (req: any, res: any) => {
    if (!req.file) {
      return res.status(400).json({ error: "Geen afbeelding geüpload" });
    }
    const validation = validateUploadedFileOnDisk(req.file.path, req.file.originalname, "image", true);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.reason || "Ongeldige afbeelding" });
    }
    const imageUrl = `/uploads/fractieleden/${req.file.filename}`;
    res.json({ success: true, imageUrl, filename: req.file.filename });
  });

  // Admin & Voorzitter: Organization Document File Upload
  router.post("/api/organization-docs/upload", requireAuth, requireBoardOrAdmin, upload.single("file"), (req: any, res: any) => {
    if (!req.file) {
      return res.status(400).json({ error: "Geen bestand geüpload" });
    }
    const validation = validateUploadedFileOnDisk(req.file.path, req.file.originalname, "document", true);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.reason || "Ongeldig documentbestand" });
    }

    const filename = req.file.filename;
    const targetDocPath = path.join(process.cwd(), "public", "uploads", "documents", filename);
    const targetDistDocPath = path.join(process.cwd(), "dist", "uploads", "documents", filename);
    const targetUploadsPath = path.join(process.cwd(), "public", "uploads", filename);

    // Ensure all target folders exist
    [
      path.dirname(targetDocPath),
      path.dirname(targetDistDocPath),
      path.dirname(targetUploadsPath)
    ].forEach((d) => {
      if (!fs.existsSync(d)) {
        try {
          fs.mkdirSync(d, { recursive: true });
        } catch (_e) {
          // ignore directory creation error if already exists
        }
      }
    });

    // Mirror file across all storage locations to prevent any path mismatch (skip same-inode bind mounts)
    const safeCopyIfDifferent = (src: string, dst: string) => {
      if (src === dst) return;
      try {
        if (fs.existsSync(dst)) {
          const statSrc = fs.statSync(src);
          const statDst = fs.statSync(dst);
          if (statSrc.dev === statDst.dev && statSrc.ino === statDst.ino) {
            return;
          }
        }
        fs.copyFileSync(src, dst);
      } catch (_e) {
        // ignore copy error
      }
    };

    if (req.file.path && fs.existsSync(req.file.path)) {
      safeCopyIfDifferent(req.file.path, targetDocPath);
      safeCopyIfDifferent(req.file.path, targetDistDocPath);
      safeCopyIfDifferent(req.file.path, targetUploadsPath);
      const safeOriginalName = path.basename(req.file.originalname).replace(/[^a-zA-Z0-9._-]/g, "_");
      if (safeOriginalName && safeOriginalName !== filename) {
        const targetOrigPub = path.join(process.cwd(), "public", "uploads", "documents", safeOriginalName);
        const targetOrigDist = path.join(process.cwd(), "dist", "uploads", "documents", safeOriginalName);
        safeCopyIfDifferent(req.file.path, targetOrigPub);
        safeCopyIfDifferent(req.file.path, targetOrigDist);
      }
    }

    const viewUrl = `/api/document/view?file=${encodeURIComponent(filename)}`;
    const directFileUrl = `/uploads/documents/${filename}`;
    const fileSize = req.file.size > 1024 * 1024 
      ? `${(req.file.size / (1024 * 1024)).toFixed(1)} MB` 
      : `${Math.round(req.file.size / 1024)} KB`;
    
    res.json({
      success: true,
      fileUrl: viewUrl, // Primary safe streaming URL that bypasses Nginx static rules
      rawFileUrl: directFileUrl,
      viewUrl,
      fileName: req.file.originalname,
      fileSize
    });
  });

  // Organization Documents CRUD (Accessible by Admin and Chairman/Board)
  router.get("/api/organization-docs", (req: any, res: any) => {
    const db = getDb();
    const docs = (db.chairmanDailyBoard && db.chairmanDailyBoard.organisatieDocs) || [];
    res.json(docs);
  });

  router.post("/api/organization-docs", requireAuth, requireBoardOrAdmin, (req: any, res: any) => {
    const { titel, beschrijving, category, fileUrl, fileName, fileSize, href, datum } = req.body;
    if (!titel || !titel.trim()) {
      return res.status(400).json({ error: "Titel is verplicht" });
    }
    const db = getDb();
    if (!db.chairmanDailyBoard) db.chairmanDailyBoard = {};
    if (!db.chairmanDailyBoard.organisatieDocs) db.chairmanDailyBoard.organisatieDocs = [];

    let safeFileUrl = fileUrl || "";
    if (safeFileUrl.startsWith("/uploads/")) {
      safeFileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(safeFileUrl))}`;
    } else if ((!safeFileUrl || safeFileUrl === "#") && fileName) {
      safeFileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(fileName))}`;
    }

    const newDoc = {
      id: "doc-" + Date.now(),
      titel: titel.trim(),
      beschrijving: beschrijving ? beschrijving.trim() : "",
      category: category ? category.trim() : "Organisatie",
      fileUrl: safeFileUrl,
      fileName: fileName || "",
      fileSize: fileSize || "",
      href: href || "",
      datum: datum || new Date().toISOString().split("T")[0],
      createdAt: new Date().toISOString()
    };

    db.chairmanDailyBoard.organisatieDocs.push(newDoc);
    db.chairmanDailyBoard.updatedAt = new Date().toISOString();
    saveDb(db);

    res.status(201).json({ message: "Document succesvol toegevoegd", doc: newDoc, docs: db.chairmanDailyBoard.organisatieDocs });
  });

  router.put("/api/organization-docs/:id", requireAuth, requireBoardOrAdmin, (req: any, res: any) => {
    const { titel, beschrijving, category, fileUrl, fileName, fileSize, href, datum } = req.body;
    const db = getDb();
    if (!db.chairmanDailyBoard || !db.chairmanDailyBoard.organisatieDocs) {
      return res.status(404).json({ error: "Geen documenten gevonden" });
    }

    const docIndex = db.chairmanDailyBoard.organisatieDocs.findIndex((d: any) => d.id === req.params.id);
    if (docIndex === -1) {
      return res.status(404).json({ error: "Document niet gevonden" });
    }

    const existing = db.chairmanDailyBoard.organisatieDocs[docIndex];
    let safeFileUrl = fileUrl !== undefined ? fileUrl : existing.fileUrl;
    if (typeof safeFileUrl === "string" && safeFileUrl.startsWith("/uploads/")) {
      safeFileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(safeFileUrl))}`;
    } else if ((!safeFileUrl || safeFileUrl === "#") && (fileName || existing.fileName)) {
      safeFileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(fileName || existing.fileName))}`;
    }

    db.chairmanDailyBoard.organisatieDocs[docIndex] = {
      ...existing,
      titel: titel !== undefined ? titel.trim() : existing.titel,
      beschrijving: beschrijving !== undefined ? beschrijving.trim() : existing.beschrijving,
      category: category !== undefined ? category.trim() : existing.category,
      fileUrl: safeFileUrl,
      fileName: fileName !== undefined ? fileName : existing.fileName,
      fileSize: fileSize !== undefined ? fileSize : existing.fileSize,
      href: href !== undefined ? href : existing.href,
      datum: datum !== undefined ? datum : existing.datum,
      updatedAt: new Date().toISOString()
    };

    db.chairmanDailyBoard.updatedAt = new Date().toISOString();
    saveDb(db);

    res.json({ message: "Document succesvol bijgewerkt", doc: db.chairmanDailyBoard.organisatieDocs[docIndex], docs: db.chairmanDailyBoard.organisatieDocs });
  });

  router.delete("/api/organization-docs/:id", requireAuth, requireBoardOrAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.chairmanDailyBoard || !db.chairmanDailyBoard.organisatieDocs) {
      return res.status(404).json({ error: "Geen documenten gevonden" });
    }

    const initialLen = db.chairmanDailyBoard.organisatieDocs.length;
    db.chairmanDailyBoard.organisatieDocs = db.chairmanDailyBoard.organisatieDocs.filter((d: any) => d.id !== req.params.id);

    if (db.chairmanDailyBoard.organisatieDocs.length === initialLen) {
      return res.status(404).json({ error: "Document niet gevonden" });
    }

    db.chairmanDailyBoard.updatedAt = new Date().toISOString();
    saveDb(db);

    res.json({ message: "Document succesvol verwijderd", docs: db.chairmanDailyBoard.organisatieDocs });
  });

  // Update Daily Board (Dagelijks Bestuur & /bestuur) Composition & Roles
  router.patch("/api/chairman/daily-board", requireAuth, requireBoardOrAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.chairmanDailyBoard) {
      db.chairmanDailyBoard = {};
    }

    const {
      partyName,
      boardTitle,
      boardSubtitle,
      pageIntro,
      status,
      chairman,
      secretary,
      treasurer,
      additionalMembers,
      organisatieDocs
    } = req.body;

    if (partyName !== undefined) db.chairmanDailyBoard.partyName = partyName;
    if (boardTitle !== undefined) db.chairmanDailyBoard.boardTitle = boardTitle;
    if (boardSubtitle !== undefined) db.chairmanDailyBoard.boardSubtitle = boardSubtitle;
    if (pageIntro !== undefined) db.chairmanDailyBoard.pageIntro = pageIntro;
    if (status !== undefined) db.chairmanDailyBoard.status = status;
    if (chairman !== undefined) db.chairmanDailyBoard.chairman = { ...(db.chairmanDailyBoard.chairman || {}), ...chairman };
    if (secretary !== undefined) db.chairmanDailyBoard.secretary = { ...(db.chairmanDailyBoard.secretary || {}), ...secretary };
    if (treasurer !== undefined) db.chairmanDailyBoard.treasurer = { ...(db.chairmanDailyBoard.treasurer || {}), ...treasurer };
    if (additionalMembers !== undefined) db.chairmanDailyBoard.additionalMembers = additionalMembers;
    if (organisatieDocs !== undefined && Array.isArray(organisatieDocs)) {
      db.chairmanDailyBoard.organisatieDocs = organisatieDocs.map((d: any) => {
        let fileUrl = d.fileUrl || "";
        if (typeof fileUrl === "string" && fileUrl.startsWith("/uploads/")) {
          fileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(fileUrl))}`;
        }
        if ((!fileUrl || fileUrl === "#") && d.fileName) {
          fileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(d.fileName))}`;
        }
        if (d.fileName && d.fileName.toLowerCase().endsWith(".pdf")) {
          ensureBestuurDocumentPdf(d.fileName).catch(() => {});
        }
        return { ...d, fileUrl };
      });
    }

    db.chairmanDailyBoard.updatedAt = new Date().toISOString();
    saveDb(db);
    res.json({ message: "Bestuurspagina en samenstelling succesvol bijgewerkt", dailyBoard: db.chairmanDailyBoard });
  });

  router.put("/api/admin/bestuur", requireAuth, requireBoardOrAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.chairmanDailyBoard) {
      db.chairmanDailyBoard = {};
    }

    const {
      partyName,
      boardTitle,
      boardSubtitle,
      pageIntro,
      status,
      chairman,
      secretary,
      treasurer,
      additionalMembers,
      organisatieDocs
    } = req.body;

    if (partyName !== undefined) db.chairmanDailyBoard.partyName = partyName;
    if (boardTitle !== undefined) db.chairmanDailyBoard.boardTitle = boardTitle;
    if (boardSubtitle !== undefined) db.chairmanDailyBoard.boardSubtitle = boardSubtitle;
    if (pageIntro !== undefined) db.chairmanDailyBoard.pageIntro = pageIntro;
    if (status !== undefined) db.chairmanDailyBoard.status = status;
    if (chairman !== undefined) db.chairmanDailyBoard.chairman = { ...(db.chairmanDailyBoard.chairman || {}), ...chairman };
    if (secretary !== undefined) db.chairmanDailyBoard.secretary = { ...(db.chairmanDailyBoard.secretary || {}), ...secretary };
    if (treasurer !== undefined) db.chairmanDailyBoard.treasurer = { ...(db.chairmanDailyBoard.treasurer || {}), ...treasurer };
    if (additionalMembers !== undefined) db.chairmanDailyBoard.additionalMembers = additionalMembers;
    if (organisatieDocs !== undefined && Array.isArray(organisatieDocs)) {
      db.chairmanDailyBoard.organisatieDocs = organisatieDocs.map((d: any) => {
        let fileUrl = d.fileUrl || "";
        if (typeof fileUrl === "string" && fileUrl.startsWith("/uploads/")) {
          fileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(fileUrl))}`;
        }
        if ((!fileUrl || fileUrl === "#") && d.fileName) {
          fileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(d.fileName))}`;
        }
        if (d.fileName && d.fileName.toLowerCase().endsWith(".pdf")) {
          ensureBestuurDocumentPdf(d.fileName).catch(() => {});
        }
        return { ...d, fileUrl };
      });
    }

    db.chairmanDailyBoard.updatedAt = new Date().toISOString();
    saveDb(db);
    res.json({ message: "Bestuurspagina en documenten succesvol opgeslagen", dailyBoard: db.chairmanDailyBoard });
  });

  // Update Chairman Notes on Meeting
  router.patch("/api/chairman/meetings/:id/notes", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const { chairmanOpeningNotes, orderNotes, speakingTimeLimits, votingProcedureNotes } = req.body;
    const db = getDb();
    const meeting = (db.secretaryMeetings || []).find((m: any) => m.id === req.params.id);
    if (!meeting) return res.status(404).json({ error: "Vergadering niet gevonden" });

    meeting.chairmanOpeningNotes = chairmanOpeningNotes !== undefined ? chairmanOpeningNotes : meeting.chairmanOpeningNotes;
    meeting.orderNotes = orderNotes !== undefined ? orderNotes : meeting.orderNotes;
    meeting.speakingTimeLimits = speakingTimeLimits !== undefined ? speakingTimeLimits : meeting.speakingTimeLimits;
    meeting.votingProcedureNotes = votingProcedureNotes !== undefined ? votingProcedureNotes : meeting.votingProcedureNotes;
    meeting.updatedAt = new Date().toISOString();

    saveDb(db);
    res.json({ message: "Voorzittersnotities vergadering opgeslagen", meeting });
  });

  // 1. Startgesprek fractie update
  router.patch("/api/chairman/fractie-start", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.chairmanFractieStart = {
      ...(db.chairmanFractieStart || {}),
      ...req.body,
      lastReviewedAt: new Date().toISOString().split("T")[0]
    };
    saveDb(db);
    res.json({ message: "Startgesprek kaders succesvol bijgewerkt", fractieStart: db.chairmanFractieStart });
  });

  // 2. Voortgangs- & functioneringsgesprekken CRUD
  router.post("/api/chairman/fractie-interviews", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const { politicianName, roleTitle, interviewDate, status, competencies, supportNeeded, expectations, notes, nextReviewDate } = req.body;
    if (!politicianName || !interviewDate) {
      return res.status(400).json({ error: "Naam fractielid en gespreksdatum zijn verplicht" });
    }

    const db = getDb();
    if (!db.chairmanFractieInterviews) db.chairmanFractieInterviews = [];

    const newInterview = {
      id: `int-${Date.now()}`,
      politicianName,
      roleTitle: roleTitle || "Raadslid",
      interviewDate,
      status: status || "gepland",
      competencies: competencies || "",
      supportNeeded: supportNeeded || "",
      expectations: expectations || "",
      notes: notes || "",
      nextReviewDate: nextReviewDate || "",
      createdAt: new Date().toISOString()
    };

    db.chairmanFractieInterviews.unshift(newInterview);
    saveDb(db);
    res.status(201).json({ message: "Voortgangsgesprek succesvol geregistreerd", interview: newInterview });
  });

  router.patch("/api/chairman/fractie-interviews/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const interview = (db.chairmanFractieInterviews || []).find((i: any) => i.id === req.params.id);
    if (!interview) return res.status(404).json({ error: "Voortgangsgesprek niet gevonden" });

    Object.assign(interview, req.body, { updatedAt: new Date().toISOString() });
    saveDb(db);
    res.json({ message: "Voortgangsgesprek bijgewerkt", interview });
  });

  router.delete("/api/chairman/fractie-interviews/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const initialLen = (db.chairmanFractieInterviews || []).length;
    db.chairmanFractieInterviews = (db.chairmanFractieInterviews || []).filter((i: any) => i.id !== req.params.id);
    if (db.chairmanFractieInterviews.length === initialLen) {
      return res.status(404).json({ error: "Voortgangsgesprek niet gevonden" });
    }
    saveDb(db);
    res.json({ message: "Voortgangsgesprek verwijderd" });
  });

  // 3. Tussenbalans update
  router.patch("/api/chairman/tussenbalans", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.chairmanTussenbalans = {
      ...(db.chairmanTussenbalans || {}),
      ...req.body,
      updatedAt: new Date().toISOString()
    };
    saveDb(db);
    res.json({ message: "Tussenbalans succesvol geactualiseerd", tussenbalans: db.chairmanTussenbalans });
  });

  // 4. Bijwonen fractievergaderingen
  router.post("/api/chairman/fractie-attendances", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const { date, attendee, keyTopics, alignmentNotes, nextDate } = req.body;
    if (!date) return res.status(400).json({ error: "Datum is verplicht" });

    const db = getDb();
    if (!db.chairmanFractieAttendances) db.chairmanFractieAttendances = [];

    const newAttendance = {
      id: `att-${Date.now()}`,
      date,
      attendee: attendee || "Sammy van Andel (Partijvoorzitter)",
      keyTopics: keyTopics || "",
      alignmentNotes: alignmentNotes || "",
      nextDate: nextDate || "",
      createdAt: new Date().toISOString()
    };

    db.chairmanFractieAttendances.unshift(newAttendance);
    saveDb(db);
    res.status(201).json({ message: "Fractiebezoek vastgelegd", attendance: newAttendance });
  });

  router.patch("/api/chairman/fractie-attendances/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const item = (db.chairmanFractieAttendances || []).find((a: any) => a.id === req.params.id);
    if (!item) return res.status(404).json({ error: "Fractiebezoek niet gevonden" });

    Object.assign(item, req.body, { updatedAt: new Date().toISOString() });
    saveDb(db);
    res.json({ message: "Fractiebezoek bijgewerkt", attendance: item });
  });

  router.delete("/api/chairman/fractie-attendances/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.chairmanFractieAttendances = (db.chairmanFractieAttendances || []).filter((a: any) => a.id !== req.params.id);
    saveDb(db);
    res.json({ message: "Fractiebezoek verwijderd" });
  });

  // 5. Bilaterale koffiegesprekken fractievoorzitter
  router.post("/api/chairman/coffee-chats", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const { date, location, topics, conclusions, actionAgreed } = req.body;
    if (!date) return res.status(400).json({ error: "Datum is verplicht" });

    const db = getDb();
    if (!db.chairmanCoffeeChats) db.chairmanCoffeeChats = [];

    const newChat = {
      id: `cof-${Date.now()}`,
      date,
      location: location || "Fractiekamer / Steenwijk",
      topics: topics || "",
      conclusions: conclusions || "",
      actionAgreed: actionAgreed || "",
      createdAt: new Date().toISOString()
    };

    db.chairmanCoffeeChats.unshift(newChat);
    saveDb(db);
    res.status(201).json({ message: "Bilateraal overleg vastgelegd", chat: newChat });
  });

  router.patch("/api/chairman/coffee-chats/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const item = (db.chairmanCoffeeChats || []).find((c: any) => c.id === req.params.id);
    if (!item) return res.status(404).json({ error: "Overleg niet gevonden" });

    Object.assign(item, req.body, { updatedAt: new Date().toISOString() });
    saveDb(db);
    res.json({ message: "Overleg bijgewerkt", chat: item });
  });

  router.delete("/api/chairman/coffee-chats/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.chairmanCoffeeChats = (db.chairmanCoffeeChats || []).filter((c: any) => c.id !== req.params.id);
    saveDb(db);
    res.json({ message: "Overleg verwijderd" });
  });

  // Commissies (Scouting & talent, communicatie, ledenwerving, programma)
  router.patch("/api/chairman/committees/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const com = (db.chairmanCommittees || []).find((c: any) => c.id === req.params.id);
    if (!com) return res.status(404).json({ error: "Commissie niet gevonden" });

    Object.assign(com, req.body, { updatedAt: new Date().toISOString() });
    saveDb(db);
    res.json({ message: "Commissiegegevens bijgewerkt", committee: com });
  });

  router.post("/api/chairman/committees", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const { name, purpose, lead, members, status, mandate, progressNotes } = req.body;
    if (!name) return res.status(400).json({ error: "Commissienaam is verplicht" });

    const db = getDb();
    if (!db.chairmanCommittees) db.chairmanCommittees = [];

    const newCom = {
      id: `com-${Date.now()}`,
      name,
      purpose: purpose || "",
      lead: lead || "",
      members: Array.isArray(members) ? members : (members ? [members] : []),
      status: status || "actief",
      mandate: mandate || "",
      progressNotes: progressNotes || "",
      createdAt: new Date().toISOString()
    };

    db.chairmanCommittees.push(newCom);
    saveDb(db);
    res.status(201).json({ message: "Commissie toegevoegd", committee: newCom });
  });

  router.delete("/api/chairman/committees/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.chairmanCommittees = (db.chairmanCommittees || []).filter((c: any) => c.id !== req.params.id);
    saveDb(db);
    res.json({ message: "Commissie verwijderd" });
  });

  // 4-Jaarcyclus milestones
  router.patch("/api/chairman/four-year-cycle/:year", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const targetYear = parseInt(req.params.year, 10);
    const db = getDb();
    const cycleYear = (db.chairmanFourYearCycle || []).find((y: any) => y.year === targetYear);
    if (!cycleYear) return res.status(404).json({ error: "Jaarcyclus niet gevonden" });

    if (req.body.milestones) cycleYear.milestones = req.body.milestones;
    if (req.body.focus) cycleYear.focus = req.body.focus;
    if (req.body.status) cycleYear.status = req.body.status;

    saveDb(db);
    res.json({ message: `Jaar ${targetYear} bijgewerkt`, cycleYear });
  });

  // Integriteitskader & rapportages
  router.patch("/api/chairman/integrity", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.chairmanIntegrity = {
      ...(db.chairmanIntegrity || {}),
      ...req.body,
      updatedAt: new Date().toISOString()
    };
    saveDb(db);
    res.json({ message: "Integriteitskader bijgewerkt", integrity: db.chairmanIntegrity });
  });

  router.post("/api/chairman/integrity/reports", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const { subject, resolution, status } = req.body;
    if (!subject) return res.status(400).json({ error: "Onderwerp melding is verplicht" });

    const db = getDb();
    if (!db.chairmanIntegrity) db.chairmanIntegrity = { reports: [] };
    if (!db.chairmanIntegrity.reports) db.chairmanIntegrity.reports = [];

    const newReport = {
      id: `int-rep-${Date.now()}`,
      date: new Date().toISOString().split("T")[0],
      subject,
      status: status || "in behandeling",
      resolution: resolution || ""
    };

    db.chairmanIntegrity.reports.unshift(newReport);
    saveDb(db);
    res.status(201).json({ message: "Integriteitsmelding vastgelegd", report: newReport });
  });

  // Inwonerssignalen & verbinding
  router.post("/api/chairman/signals", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const { location, topic, source, status, followUp } = req.body;
    if (!topic || !location) return res.status(400).json({ error: "Locatie en onderwerp zijn verplicht" });

    const db = getDb();
    if (!db.chairmanNetwork) db.chairmanNetwork = { communitySignals: [], colleagueChairs: [] };
    if (!db.chairmanNetwork.communitySignals) db.chairmanNetwork.communitySignals = [];

    const newSignal = {
      id: `sig-${Date.now()}`,
      location,
      topic,
      source: source || "Inwonergesprek / Inloop",
      receivedDate: new Date().toISOString().split("T")[0],
      status: status || "nieuw",
      followUp: followUp || ""
    };

    db.chairmanNetwork.communitySignals.unshift(newSignal);
    saveDb(db);
    res.status(201).json({ message: "Inwonerssignaal geregistreerd", signal: newSignal });
  });

  router.patch("/api/chairman/signals/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const signal = (db.chairmanNetwork?.communitySignals || []).find((s: any) => s.id === req.params.id);
    if (!signal) return res.status(404).json({ error: "Signaal niet gevonden" });

    Object.assign(signal, req.body, { updatedAt: new Date().toISOString() });
    saveDb(db);
    res.json({ message: "Signaal bijgewerkt", signal });
  });

  router.delete("/api/chairman/signals/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    if (db.chairmanNetwork?.communitySignals) {
      db.chairmanNetwork.communitySignals = db.chairmanNetwork.communitySignals.filter((s: any) => s.id !== req.params.id);
      saveDb(db);
    }
    res.json({ message: "Signaal verwijderd" });
  });

  // Colleague Chairs (Collega-voorzitters Steenwijkerland) CRUD
  router.post("/api/chairman/colleague-chairs", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const { party, contactPerson, lastContact, notes, email, phone } = req.body;
    if (!party) return res.status(400).json({ error: "Partijnaam is verplicht" });

    const db = getDb();
    if (!db.chairmanNetwork) db.chairmanNetwork = { communitySignals: [], colleagueChairs: [] };
    if (!Array.isArray(db.chairmanNetwork.colleagueChairs)) db.chairmanNetwork.colleagueChairs = [];

    const newChair = {
      id: `chair-${Date.now()}`,
      party: String(party).trim(),
      contactPerson: contactPerson || "Voorzitter",
      lastContact: lastContact || new Date().toISOString().split("T")[0],
      notes: notes || "",
      email: email || "",
      phone: phone || ""
    };

    db.chairmanNetwork.colleagueChairs.push(newChair);
    saveDb(db);
    res.status(201).json({ message: "Collega-voorzitter toegevoegd", chair: newChair, colleagueChairs: db.chairmanNetwork.colleagueChairs });
  });

  router.patch("/api/chairman/colleague-chairs/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.chairmanNetwork?.colleagueChairs) return res.status(404).json({ error: "Geen contacten gevonden" });

    let chair = db.chairmanNetwork.colleagueChairs.find((c: any) => c.id === req.params.id);
    if (!chair) {
      // fallback by party if id not present
      chair = db.chairmanNetwork.colleagueChairs.find((c: any) => c.party === req.params.id);
    }
    if (!chair) return res.status(404).json({ error: "Collega-voorzitter niet gevonden" });

    const { party, contactPerson, lastContact, notes, email, phone } = req.body;
    if (party !== undefined) chair.party = party;
    if (contactPerson !== undefined) chair.contactPerson = contactPerson;
    if (lastContact !== undefined) chair.lastContact = lastContact;
    if (notes !== undefined) chair.notes = notes;
    if (email !== undefined) chair.email = email;
    if (phone !== undefined) chair.phone = phone;

    saveDb(db);
    res.json({ message: "Contactgegevens bijgewerkt", chair, colleagueChairs: db.chairmanNetwork.colleagueChairs });
  });

  router.delete("/api/chairman/colleague-chairs/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    if (db.chairmanNetwork?.colleagueChairs) {
      db.chairmanNetwork.colleagueChairs = db.chairmanNetwork.colleagueChairs.filter((c: any) => (c.id || c.party) !== req.params.id);
      saveDb(db);
    }
    res.json({ message: "Collega-voorzitter verwijderd", colleagueChairs: db.chairmanNetwork?.colleagueChairs || [] });
  });

  // Export Chairman Dossier CSV
  router.get("/api/chairman/export/dossier", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const interviews = db.chairmanFractieInterviews || [];

    const headers = ["ID", "Fractielid", "Functie", "Gespreksdatum", "Status", "Competenties", "Ondersteuningsbehoefte", "Verwachtingen", "Volgende_Afspraak", "Notities"];
    const rows = interviews.map((i: any) => [
      `"${i.id || ""}"`,
      `"${(i.politicianName || "").replace(/"/g, '""')}"`,
      `"${(i.roleTitle || "").replace(/"/g, '""')}"`,
      `"${i.interviewDate || ""}"`,
      `"${i.status || ""}"`,
      `"${(i.competencies || "").replace(/"/g, '""')}"`,
      `"${(i.supportNeeded || "").replace(/"/g, '""')}"`,
      `"${(i.expectations || "").replace(/"/g, '""')}"`,
      `"${i.nextReviewDate || ""}"`,
      `"${(i.notes || "").replace(/"/g, '""')}"`
    ].join(","));

    const csvContent = [headers.join(","), ...rows].join("\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="voorzitter_fractiegesprekken_${new Date().toISOString().split("T")[0]}.csv"`);
    res.send(csvContent);
  });


  return router;
}
