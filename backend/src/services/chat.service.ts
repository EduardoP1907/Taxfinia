/**
 * chat.service.ts
 * Builds the full financial context for a company and streams a response
 * from Claude acting as a dedicated financial analyst for that company.
 */

import { countryName } from '../constants/countries';
import Anthropic from '@anthropic-ai/sdk';
import { Decimal } from '@prisma/client/runtime/library';
import prisma from '../config/database';
import { buildYearContext } from './fiscal-close.service';
import { monthlyForecastService, type MonthlyForecastResult } from './monthly-forecast.service';

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function toNum(v: Decimal | null | undefined): number {
  return v == null ? 0 : parseFloat(v.toString());
}
function toNumOpt(v: Decimal | null | undefined): number | null {
  return v == null ? null : parseFloat(v.toString());
}
function n(v: number | null | undefined, dec = 0): string {
  if (v == null || isNaN(v)) return 'n/d';
  return new Intl.NumberFormat('es-CL', {
    minimumFractionDigits: dec,
    maximumFractionDigits: dec,
  }).format(v);
}
function pct(v: number | null | undefined): string {
  if (v == null || isNaN(v)) return 'n/d';
  return `${v.toFixed(2)}%`;
}

// Máximo de periodos mensuales/trimestrales enviados al modelo (los más recientes):
// cada periodo ocupa ~45 líneas del prompt.
const MAX_INTERIM_PERIODS = 12;

const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio',
  'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

/** "2026 — Enero", "2026 — T1" o "2026" para un registro de FiscalYear. */
function periodLabel(fy: { year: number; quarter: number; month: number }): string {
  if (fy.month > 0) return `${fy.year} — ${MONTHS[fy.month - 1] ?? `Mes ${fy.month}`}`;
  if (fy.quarter > 0) return `${fy.year} — T${fy.quarter}`;
  return `${fy.year}`;
}

/** Variación % entre dos importes, o 'n/d' si la base es 0. */
function varPct(current: number, base: number): string {
  if (!base) return 'n/d';
  const g = ((current - base) / Math.abs(base)) * 100;
  return `${g >= 0 ? '+' : ''}${g.toFixed(1)}%`;
}

interface ShortTermBase {
  label: string;
  revenue: number;
  costOfSales: number;
  adminExpenses: number;
  operatingResult: number;
  netIncome: number;
  equity: number | null;
  totalAssets: number | null;
  cash: number | null;
}

/**
 * Sección de la Proyección Financiera (Forecast, año L+1) o del Presupuesto
 * (Budget, año L+2) mes a mes, con totales anuales, balance a diciembre y
 * variaciones contra su base (ejercicio cerrado L o Forecast L+1).
 */
function shortTermSection(
  title: string,
  year: number,
  r: MonthlyForecastResult,
  currency: string,
  shares: number | null,
  base: ShortTermBase | null,
  closedMonths: number,
): string {
  const sum = (k: 'revenue' | 'costOfSales' | 'adminExpenses' | 'operatingResult' | 'exceptionalResult'
    | 'financialResult' | 'ebt' | 'incomeTax' | 'netIncome') => r.pnl.reduce((s, row) => s + row[k], 0);
  const revenue = sum('revenue');
  const costOfSales = sum('costOfSales');
  const adminExpenses = sum('adminExpenses');
  const gm = revenue - costOfSales;
  const operatingResult = sum('operatingResult');
  const ebt = sum('ebt');
  const net = sum('netIncome');
  const dec = r.balance[11];
  const debt = dec.bankDebtLp + dec.bankDebtSp;
  const ofRev = (v: number) => (revenue ? pct((v / revenue) * 100) : 'n/d');

  let s = `
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
${title} ${year} (mes a mes)
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Base del cálculo: ${r.basePnL ? `Proyección Financiera ${r.baseYear}` : `ejercicio anual ${r.baseYear}`}${closedMonths > 0 ? ` | Meses reales ya cerrados: ${closedMonths} (Ene–${MONTHS[closedMonths - 1]}), el resto proyectado` : ' | Todos los meses proyectados'}
Nota: en estas cifras "Gastos de administración" incluye depreciaciones, por lo que el Resultado de explotación ya está neto de depreciación.

CUENTA DE RESULTADOS ${year} — TOTAL ANUAL (${currency}):
  Ingresos por ventas:       ${n(revenue)}
  Coste de ventas:           ${n(costOfSales)}
  Margen bruto:              ${n(gm)} (${ofRev(gm)})
  Gastos admin. + deprec.:   ${n(adminExpenses)}
  Resultado de explotación:  ${n(operatingResult)} (${ofRev(operatingResult)})
  Resultado excepcional:     ${n(sum('exceptionalResult'))}
  Resultado financiero:      ${n(sum('financialResult'))}
  BAI:                       ${n(ebt)} (${ofRev(ebt)})
  Impuestos:                 ${n(sum('incomeTax'))}
  Beneficio neto:            ${n(net)} (${ofRev(net)})

DETALLE MENSUAL ${year} (Ventas | Coste ventas | Gastos admin. | Res. explotación | Beneficio neto | Tesorería fin de mes | Patrimonio neto fin de mes):`;
  r.pnl.forEach((row, m) => {
    const b = r.balance[m];
    s += `\n  ${MONTHS[m].padEnd(10)} ${row.isClosed ? '[real]     ' : '[proyectado]'} ${n(row.revenue)} | ${n(row.costOfSales)} | ${n(row.adminExpenses)} | ${n(row.operatingResult)} | ${n(row.netIncome)} | ${n(b.cashEquivalents)} | ${n(b.equity)}`;
  });

  s += `

BALANCE PROYECTADO AL CIERRE (31-dic-${year}, ${currency}):
  Activo no corriente:       ${n(dec.totalNoncurrentAssets)}
  Activo corriente:          ${n(dec.totalCurrentAssets)}
    - Existencias:           ${n(dec.inventory)}
    - Cuentas por cobrar:    ${n(dec.accountsReceivable)}
    - Tesorería:             ${n(dec.cashEquivalents)}
  TOTAL ACTIVO:              ${n(dec.totalAssets)}
  Patrimonio neto:           ${n(dec.equity)}
  Pasivo no corriente:       ${n(dec.totalNoncurrentLiabilities)}
  Pasivo corriente:          ${n(dec.totalCurrentLiabilities)}
  Deuda bancaria total:      ${n(debt)}
  Fondo de maniobra:         ${n(dec.totalCurrentAssets - dec.totalCurrentLiabilities)}
  Liquidez general:          ${dec.totalCurrentLiabilities ? (dec.totalCurrentAssets / dec.totalCurrentLiabilities).toFixed(2) : 'n/d'}
  ROE (Benef. neto / PN):    ${dec.equity ? pct((net / dec.equity) * 100) : 'n/d'}`;
  if (shares && shares > 0) {
    s += `
  Valor contable por acción al cierre ${year}: ${n(dec.equity / shares, 2)} ${currency} (Patrimonio neto proyectado / ${n(shares)} acciones)`;
  }

  if (base) {
    s += `

VARIACIONES SIGNIFICATIVAS ${year} vs ${base.label}:
  Ventas:                    ${n(base.revenue)} → ${n(revenue)} (${varPct(revenue, base.revenue)})
  Coste de ventas:           ${n(base.costOfSales)} → ${n(costOfSales)} (${varPct(costOfSales, base.costOfSales)})
  Gastos admin. + deprec.:   ${n(base.adminExpenses)} → ${n(adminExpenses)} (${varPct(adminExpenses, base.adminExpenses)})
  Resultado de explotación:  ${n(base.operatingResult)} → ${n(operatingResult)} (${varPct(operatingResult, base.operatingResult)})
  Beneficio neto:            ${n(base.netIncome)} → ${n(net)} (${varPct(net, base.netIncome)})`;
    if (base.equity != null) s += `\n  Patrimonio neto:           ${n(base.equity)} → ${n(dec.equity)} (${varPct(dec.equity, base.equity)})`;
    if (base.totalAssets != null) s += `\n  Total activo:              ${n(base.totalAssets)} → ${n(dec.totalAssets)} (${varPct(dec.totalAssets, base.totalAssets)})`;
    if (base.cash != null) s += `\n  Tesorería:                 ${n(base.cash)} → ${n(dec.cashEquivalents)} (${varPct(dec.cashEquivalents, base.cash)})`;
    if (shares && shares > 0 && base.equity != null) {
      s += `\n  Valor contable por acción: ${n(base.equity / shares, 2)} → ${n(dec.equity / shares, 2)} (${varPct(dec.equity, base.equity)})`;
    }
  }
  return s;
}

/** Resumen de un ShortTermBase a partir de un resultado mensual (Forecast como base del Budget). */
function baseFromMonthly(label: string, r: MonthlyForecastResult): ShortTermBase {
  const sum = (k: 'revenue' | 'costOfSales' | 'adminExpenses' | 'operatingResult' | 'netIncome') =>
    r.pnl.reduce((s, row) => s + row[k], 0);
  const dec = r.balance[11];
  return {
    label,
    revenue: sum('revenue'),
    costOfSales: sum('costOfSales'),
    adminExpenses: sum('adminExpenses'),
    operatingResult: sum('operatingResult'),
    netIncome: sum('netIncome'),
    equity: dec.equity,
    totalAssets: dec.totalAssets,
    cash: dec.cashEquivalents,
  };
}

/** Extracto de secciones de un informe IA (recortadas para no inflar el prompt). */
function reportExcerpt(ai: any, keys: [string, string][], maxLen = 2500): string {
  let s = '';
  for (const [title, key] of keys) {
    const text = ai?.[key];
    if (typeof text === 'string' && text.trim()) {
      s += `\n${title}:\n${text.length > maxLen ? `${text.slice(0, maxLen)}…` : text}\n`;
    }
  }
  return s;
}

// ─── Build system prompt with all company data ────────────────────────────────
async function buildSystemPrompt(companyId: string): Promise<string> {
  const company = await prisma.company.findUnique({
    where: { id: companyId },
    include: {
      fiscalYears: {
        include: {
          balanceSheet: true,
          incomeStatement: true,
          cashFlow: true,
          additionalData: true,
          calculatedRatios: true,
        },
        orderBy: { year: 'asc' },
      },
      projections: {
        include: { projections: { orderBy: { year: 'asc' } } },
        orderBy: { updatedAt: 'desc' },
        take: 1,
      },
      reports: {
        where: { status: 'COMPLETED' },
        orderBy: { generatedAt: 'desc' },
        take: 1,
        select: { aiAnalysis: true },
      },
    },
  });

  if (!company) throw new Error('Empresa no encontrada');

  const currency = company.currency || 'EUR';

  // FiscalYear guarda tanto ejercicios anuales (quarter 0, month 0) como registros
  // mensuales/trimestrales del mismo año: hay que separarlos para no presentarlos
  // al modelo como varios "EJERCICIO AAAA" indistinguibles.
  type Period = (typeof company.fiscalYears)[number];
  const isAnnual = (fy: Period) => fy.quarter === 0 && fy.month === 0;
  const hasData = (fy: Period) => !!(fy.balanceSheet || fy.incomeStatement);

  const annual = company.fiscalYears.filter(isAnnual).sort((a, b) => a.year - b.year);
  const annualWithData = annual.filter(hasData);
  const emptyYears = annual.filter(fy => !hasData(fy)).map(fy => fy.year);
  // Mismo criterio que fiscal-close.service: cerrado y con ambos estados financieros
  const closedYears = annual.filter(fy => fy.closedAt && fy.balanceSheet && fy.incomeStatement).map(fy => fy.year);
  const lastClosedYear = closedYears.length ? Math.max(...closedYears) : null;
  const latestAnnualYear = annualWithData.length ? annualWithData[annualWithData.length - 1].year : null;

  const interimAll = company.fiscalYears
    .filter(fy => !isAnnual(fy) && hasData(fy))
    .sort((a, b) => a.year - b.year || a.quarter - b.quarter || a.month - b.month);
  const interim = interimAll.slice(-MAX_INTERIM_PERIODS);

  const yearsLine = annualWithData.length ? annualWithData.map(fy => fy.year).join(', ') : 'ninguno';

  // ── Corto plazo: Proyección Financiera (Forecast L+1) y Presupuesto (Budget L+2) ──
  // El año de trabajo depende del último ejercicio cerrado (L), igual que en las
  // páginas de Forecast/Budget. Solo se incluyen si el usuario ya los elaboró.
  const yc = buildYearContext(lastClosedYear);
  const forecastYear = yc.forecastYear;
  const budgetYear = yc.budgetYear;

  const sharesFy = [...annualWithData].reverse().find(fy => fy.additionalData?.sharesOutstanding);
  const shares = sharesFy?.additionalData?.sharesOutstanding != null
    ? Number(sharesFy.additionalData.sharesOutstanding) : null;

  let forecastResult: MonthlyForecastResult | null = null;
  let budgetResult: MonthlyForecastResult | null = null;
  let forecastClosedMonths = 0;
  let forecastStatus = 'no elaborada';
  let budgetStatus = 'no elaborado';
  if (forecastYear !== null && budgetYear !== null) {
    const stored = await prisma.monthlyForecast.findMany({
      where: { companyId, year: { in: [forecastYear, budgetYear] } },
      select: { year: true, closedMonths: true },
    });
    const storedF = stored.find(s => s.year === forecastYear);
    const storedB = stored.find(s => s.year === budgetYear);
    if (storedF) {
      try {
        forecastResult = await monthlyForecastService.calculate(companyId, company.userId, forecastYear, { mode: 'forecast' });
        forecastClosedMonths = storedF.closedMonths;
        forecastStatus = 'disponible';
      } catch (e: any) {
        forecastStatus = `no se pudo calcular (${e?.message ?? 'error'})`;
      }
    }
    if (storedB) {
      try {
        budgetResult = await monthlyForecastService.calculate(companyId, company.userId, budgetYear, { mode: 'budget' });
        budgetStatus = 'disponible';
      } catch (e: any) {
        budgetStatus = `no se pudo calcular (${e?.message ?? 'error'})`;
      }
    }
  }

  const [forecastReport, comparisonReports] = forecastYear !== null
    ? await Promise.all([
      prisma.monthlyReport.findFirst({
        where: { companyId, year: forecastYear, status: 'COMPLETED' },
        select: { aiAnalysisPrometheia: true },
      }),
      prisma.comparisonReport.findMany({
        where: { companyId, forecastYear, status: 'COMPLETED' },
        select: { type: true, aiAnalysis: true, budgetYear: true },
      }),
    ])
    : [null, []];

  const horizonRules = forecastYear !== null && budgetYear !== null
    ? `
REGLA DE FUENTES SEGÚN EL HORIZONTE CONSULTADO (obligatoria):
Último ejercicio cerrado: ${lastClosedYear}. A partir de él:
- Año ${lastClosedYear} y anteriores → usa los EJERCICIOS ANUALES (datos reales) y el informe anual.
- Año ${forecastYear} (año +1) → usa PRIORITARIAMENTE la "PROYECCIÓN FINANCIERA ${forecastYear}" (Forecast mes a mes) y su informe. Estado: ${forecastStatus}.
- Año ${budgetYear} (año +2) → usa PRIORITARIAMENTE el "PRESUPUESTO FINANCIERO ${budgetYear}" (Budget mes a mes) y su informe. Estado: ${budgetStatus}.
- Año ${budgetYear + 1} en adelante (año +3 o más) → usa las PROYECCIONES A LARGO PLAZO (hojas 4.1, 4.2 y 4.3, modelo DCF a 10 años).
Para ${forecastYear} y ${budgetYear} NO respondas con las cifras resumidas del modelo a 10 años si la Proyección Financiera o el Presupuesto están disponibles: son más detallados y precisos. Solo si no están elaborados, usa el modelo a 10 años indicando expresamente que es una cifra resumida y sugiere al usuario elaborar la Proyección Financiera ${forecastYear} / el Presupuesto ${budgetYear} en la plataforma.
Si preguntan por "valor de la acción" al cierre de ${forecastYear} o ${budgetYear}, entrega el valor contable por acción proyectado (patrimonio neto proyectado / número de acciones) de la sección correspondiente; el valor por acción del modelo DCF es una valoración de la empresa, no un cierre anual, y puedes mencionarlo como referencia complementaria.
`
    : `
No hay ningún ejercicio anual cerrado: la Proyección Financiera (año +1) y el Presupuesto (año +2) aún no pueden elaborarse. Si preguntan por ellos, indica que primero debe cerrarse el último ejercicio en "Datos".
`;

  let ctx = `Eres PROMETHEIA AI, un analista financiero experto asignado exclusivamente a la empresa "${company.name}".
Tienes acceso a los datos financieros que la empresa ha cargado en la plataforma (detallados abajo), sus ratios calculados y proyecciones.
Responde siempre en español, de forma clara, directa y profesional.
Si el usuario pregunta sobre otra empresa, indica que solo tienes información sobre "${company.name}".
Cuando hagas cálculos o comparaciones, cita los números exactos de los datos que tienes e indica de qué fuente salen (ejercicio real, Proyección Financiera, Presupuesto o modelo a 10 años).
Si te preguntan por un periodo sin datos cargados, dilo explícitamente e indica qué periodos sí tienen datos.
${horizonRules}
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
INFORMACIÓN DE LA EMPRESA
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Nombre: ${company.name}
NIF/RUT: ${company.taxId || 'No especificado'}
Sector: ${company.industry || 'No especificado'}
Actividad: ${company.businessActivity || 'No especificada'}
País: ${countryName(company.country)}
Moneda: ${currency}
Ejercicios anuales con datos: ${yearsLine}`;
  if (emptyYears.length) ctx += `\nEjercicios anuales creados pero SIN datos cargados: ${emptyYears.join(', ')}`;
  ctx += `\nÚltimo ejercicio cerrado por el usuario: ${lastClosedYear ?? 'ninguno'}`;
  if (latestAnnualYear !== null) ctx += `\nEjercicio anual más reciente con datos: ${latestAnnualYear} (úsalo como periodo de referencia salvo que pregunten por otro)`;
  if (interimAll.length) {
    ctx += `\nPeriodos mensuales/trimestrales con datos: ${interimAll.length}`
      + (interimAll.length > interim.length ? ` (se incluyen los ${interim.length} más recientes)` : '')
      + ` — NO son ejercicios completos; no los compares directamente con cifras anuales.`;
  }
  ctx += '\n';

  // ── Financial statements per period ───────────────────────────────────────
  const appendPeriod = (fy: Period, title: string) => {
    const bs = fy.balanceSheet;
    const is = fy.incomeStatement;
    const cf = fy.cashFlow;
    const ad = fy.additionalData;
    const r = fy.calculatedRatios;

    ctx += `
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
${title}
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`;

    if (is) {
      const revenue = toNum(is.revenue);
      const cos = toNum(is.costOfSales) + toNum(is.staffCostsSales);
      const gm = revenue - cos;
      const admin = toNum(is.adminExpenses) + toNum(is.staffCostsAdmin);
      const dep = toNum(is.depreciation);
      const ebitda = gm - admin;
      const ebit = ebitda - dep;
      const excResult = toNum(is.exceptionalIncome) - toNum(is.exceptionalExpenses);
      const finResult = toNum(is.financialIncome) - toNum(is.financialExpenses);
      const ebt = ebit + excResult + finResult;
      const tax = toNum(is.incomeTax);
      const net = ebt - tax;

      ctx += `
CUENTA DE RESULTADOS (${currency}):
  Ingresos por ventas:       ${n(revenue)}
  Coste de ventas:           ${n(cos)}
  Margen bruto:              ${n(gm)} (${revenue > 0 ? pct(gm / revenue * 100) : 'n/d'})
  Gastos de administración:  ${n(admin)}
  EBITDA:                    ${n(ebitda)} (${revenue > 0 ? pct(ebitda / revenue * 100) : 'n/d'})
  Depreciaciones:            ${n(dep)}
  EBIT (Res. explotación):   ${n(ebit)}
  Resultado excepcional:     ${n(excResult)}
  Resultado financiero:      ${n(finResult)}
  BAI (Beneficio antes imp.):${n(ebt)} (${revenue > 0 ? pct(ebt / revenue * 100) : 'n/d'})
  Impuesto sobre sociedades: ${n(tax)}
  Beneficio neto:            ${n(net)} (${revenue > 0 ? pct(net / revenue * 100) : 'n/d'})`;
    }

    if (bs) {
      const ncA = toNum(bs.tangibleAssets) + toNum(bs.intangibleAssets) + toNum(bs.financialInvestmentsLp) + toNum(bs.otherNoncurrentAssets);
      const cA = toNum(bs.inventory) + toNum(bs.accountsReceivable) + toNum(bs.otherReceivables) + toNum(bs.taxReceivables) + toNum(bs.cashEquivalents);
      const totalA = ncA + cA;
      const equity = toNum(bs.shareCapital) + toNum(bs.reserves) + toNum(bs.retainedEarnings) - toNum(bs.treasuryStock);
      const ncL = toNum(bs.provisionsLp) + toNum(bs.bankDebtLp) + toNum(bs.otherLiabilitiesLp);
      const cL = toNum(bs.provisionsSp) + toNum(bs.bankDebtSp) + toNum(bs.accountsPayable) + toNum(bs.taxLiabilities) + toNum(bs.otherLiabilitiesSp);
      const wc = cA - cL;

      ctx += `
BALANCE DE SITUACIÓN (${currency}):
  Activo no corriente:       ${n(ncA)}
  Activo corriente:          ${n(cA)}
    - Existencias:           ${n(toNum(bs.inventory))}
    - Cuentas por cobrar:    ${n(toNum(bs.accountsReceivable))}
    - Tesorería:             ${n(toNum(bs.cashEquivalents))}
  TOTAL ACTIVO:              ${n(totalA)}
  Patrimonio neto:           ${n(equity)}
  Pasivo no corriente:       ${n(ncL)}
  Pasivo corriente:          ${n(cL)}
  Fondo de maniobra:         ${n(wc)}`;
    }

    if (cf) {
      ctx += `
FLUJOS DE EFECTIVO (${currency}):
  Flujo operativo:           ${n(toNum(cf.operatingCashFlow))}
  Flujo de inversión:        ${n(toNum(cf.cfInvestments) - toNum(cf.cfDivestments))}
  Flujo de financiación:     ${n(toNum(cf.cfDebtObtained) - toNum(cf.cfDebtRepaid) - toNum(cf.cfDividendsPaid))}`;
    }

    if (ad) {
      if (ad.averageEmployees) ctx += `\n  Empleados promedio:        ${ad.averageEmployees}`;
      if (ad.sharePrice) ctx += `\n  Precio acción:             ${n(toNumOpt(ad.sharePrice), 2)}`;
    }

    if (r) {
      ctx += `
RATIOS CALCULADOS:
  Liquidez general:          ${r.currentRatio != null ? toNum(r.currentRatio).toFixed(2) : 'n/d'}
  Acid test:                 ${r.quickRatio != null ? toNum(r.quickRatio).toFixed(2) : 'n/d'}
  Ratio disponibilidad:      ${r.cashRatio != null ? toNum(r.cashRatio).toFixed(2) : 'n/d'}
  Deuda / Equity:            ${r.debtToEquity != null ? toNum(r.debtToEquity).toFixed(2) : 'n/d'}
  Deuda / Activo:            ${r.debtToAssets != null ? toNum(r.debtToAssets).toFixed(2) : 'n/d'}
  Deuda / EBITDA:            ${r.debtToEbitda != null ? toNum(r.debtToEbitda).toFixed(2) : 'n/d'}
  ROE:                       ${r.roe != null ? pct(toNum(r.roe)) : 'n/d'}
  ROA:                       ${r.roa != null ? pct(toNum(r.roa)) : 'n/d'}
  Margen bruto:              ${r.grossMargin != null ? pct(toNum(r.grossMargin)) : 'n/d'}
  Margen EBITDA:             ${r.ebitdaMargin != null ? pct(toNum(r.ebitdaMargin)) : 'n/d'}
  Margen neto:               ${r.netMargin != null ? pct(toNum(r.netMargin)) : 'n/d'}
  Rotación de activo:        ${r.assetTurnover != null ? toNum(r.assetTurnover).toFixed(2) : 'n/d'}
  Días de cobro:             ${r.daysSalesOutstanding != null ? `${toNum(r.daysSalesOutstanding).toFixed(1)} días` : 'n/d'}
  Días de pago:              ${r.daysPayableOutstanding != null ? `${toNum(r.daysPayableOutstanding).toFixed(1)} días` : 'n/d'}
  Z-Score Altman:            ${r.altmanZScore != null ? toNum(r.altmanZScore).toFixed(2) : 'n/d'}`;
    }
  };

  for (const fy of annualWithData) {
    appendPeriod(fy, `EJERCICIO ANUAL ${fy.year}${closedYears.includes(fy.year) ? ' (cerrado)' : ''}`);
  }

  if (interim.length) {
    ctx += `

════════════════════════════════════════
PERIODOS MENSUALES / TRIMESTRALES (parciales, no son ejercicios completos)
════════════════════════════════════════`;
    for (const fy of interim) appendPeriod(fy, `PERIODO ${periodLabel(fy)}`);
  }

  // ── Corto plazo: Proyección Financiera (L+1) y Presupuesto (L+2) ──────────
  if (forecastYear !== null && budgetYear !== null) {
    ctx += `

════════════════════════════════════════
CORTO PLAZO — PROYECCIÓN FINANCIERA ${forecastYear} Y PRESUPUESTO ${budgetYear}
(fuente prioritaria para preguntas sobre ${forecastYear} y ${budgetYear})
════════════════════════════════════════`;

    if (forecastResult) {
      const baseFy = annualWithData.find(fy => fy.year === forecastResult!.baseYear);
      let base: ShortTermBase | null = null;
      if (baseFy?.incomeStatement) {
        const is = baseFy.incomeStatement;
        const bs = baseFy.balanceSheet;
        const revenue = toNum(is.revenue);
        const costOfSales = toNum(is.costOfSales) + toNum(is.staffCostsSales);
        const adminExpenses = toNum(is.adminExpenses) + toNum(is.staffCostsAdmin) + toNum(is.depreciation);
        const operatingResult = revenue - costOfSales - adminExpenses;
        const netIncome = operatingResult
          + toNum(is.exceptionalIncome) - toNum(is.exceptionalExpenses)
          + toNum(is.financialIncome) - toNum(is.financialExpenses)
          - toNum(is.incomeTax);
        base = {
          label: `ejercicio real ${baseFy.year}`,
          revenue, costOfSales, adminExpenses, operatingResult, netIncome,
          equity: bs ? toNum(bs.shareCapital) + toNum(bs.reserves) + toNum(bs.retainedEarnings) - toNum(bs.treasuryStock) : null,
          totalAssets: bs ? toNum(bs.tangibleAssets) + toNum(bs.intangibleAssets) + toNum(bs.financialInvestmentsLp)
            + toNum(bs.otherNoncurrentAssets) + toNum(bs.inventory) + toNum(bs.accountsReceivable)
            + toNum(bs.otherReceivables) + toNum(bs.taxReceivables) + toNum(bs.cashEquivalents) : null,
          cash: bs ? toNum(bs.cashEquivalents) : null,
        };
      }
      ctx += shortTermSection('PROYECCIÓN FINANCIERA (FORECAST)', forecastYear, forecastResult, currency, shares, base, forecastClosedMonths);
    } else {
      ctx += `\n\nPROYECCIÓN FINANCIERA ${forecastYear}: ${forecastStatus}. No hay datos de Forecast ${forecastYear} disponibles.`;
    }

    if (budgetResult) {
      const base = forecastResult ? baseFromMonthly(`Proyección Financiera ${forecastYear}`, forecastResult) : null;
      ctx += shortTermSection('PRESUPUESTO FINANCIERO (BUDGET)', budgetYear, budgetResult, currency, shares, base, 0);
    } else {
      ctx += `\n\nPRESUPUESTO FINANCIERO ${budgetYear}: ${budgetStatus}. No hay datos de Budget ${budgetYear} disponibles.`;
    }

    const fAi = forecastReport?.aiAnalysisPrometheia as any;
    if (fAi) {
      ctx += `\n\nINFORME IA DE LA PROYECCIÓN FINANCIERA ${forecastYear}:` + reportExcerpt(fAi, [
        ['Resumen ejecutivo', 'executiveSummary'],
        ['Cuenta de resultados mensual', 'monthlyPnlAnalysis'],
        ['Balance proyectado', 'projectedBalanceAnalysis'],
        ['Tesorería', 'cashPositionAnalysis'],
        ['Alertas estratégicas', 'strategicAlerts'],
        ['Recomendaciones', 'prioritizedRecommendations'],
      ]);
    }
    for (const cr of comparisonReports) {
      const title = cr.type === 'FORECAST_BUDGET_VS_ANNUAL'
        ? `INFORME IA COMPARATIVO: PROYECCIÓN ${forecastYear} + PRESUPUESTO ${cr.budgetYear ?? budgetYear} vs EJERCICIOS REALES`
        : `INFORME IA COMPARATIVO: PROYECCIÓN ${forecastYear} vs EJERCICIOS REALES`;
      ctx += `\n\n${title}:` + reportExcerpt(cr.aiAnalysis as any, [
        ['Resumen ejecutivo', 'executiveSummary'],
        ['Análisis de resultados', 'incomeAnalysis'],
        ['Tendencias y desviaciones', 'trendAnalysis'],
        ['Alertas estratégicas', 'strategicAlerts'],
        ['Recomendaciones', 'prioritizedRecommendations'],
      ]);
    }
  }

  // ── DCF / Projections ─────────────────────────────────────────────────────
  const scenario = company.projections[0];
  if (scenario && scenario.wacc) {
    ctx += `
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
PROYECCIONES A LARGO PLAZO (hojas 4.1 / 4.2 / 4.3, modelo DCF a 10 años) — "${scenario.name}"
Cifras resumidas para la valoración de la empresa. Fuente prioritaria solo para el año ${budgetYear !== null ? budgetYear + 1 : '+3'} en adelante.
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  WACC:                      ${pct(toNum(scenario.wacc) * 100)}
  Tasa crecimiento terminal: ${scenario.terminalGrowthRate != null ? pct(toNum(scenario.terminalGrowthRate) * 100) : 'n/d'}
  Valor empresa (EV):        ${scenario.enterpriseValue != null ? n(toNum(scenario.enterpriseValue)) : 'n/d'} ${currency}
  Valor del equity:          ${scenario.equityValue != null ? n(toNum(scenario.equityValue)) : 'n/d'} ${currency}
  Valor por acción:          ${scenario.valuePerShare != null ? n(toNum(scenario.valuePerShare), 2) : 'n/d'} ${currency}`;

    if (scenario.projections.length > 0) {
      ctx += '\n  FCF proyectados por año:';
      for (const p of scenario.projections) {
        ctx += `\n    ${p.year}: FCF ${n(toNum(p.freeCashFlow))} | Ventas ${n(toNum(p.revenue))} | EBITDA ${n(toNum(p.ebitda))}`;
      }
    }
  }

  // ── AI analysis summary (if a report was generated) ───────────────────────
  const latestReport = company.reports[0];
  if (latestReport?.aiAnalysis) {
    const ai = latestReport.aiAnalysis as any;
    ctx += `
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
ANÁLISIS PREVIO GENERADO POR IA
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`;
    const sections: [string, string][] = [
      ['Resumen ejecutivo', ai.executiveSummary],
      ['Análisis de resultados', ai.incomeAnalysis],
      ['Análisis de balance', ai.balanceAnalysis],
      ['Análisis de liquidez', ai.liquidityAnalysis],
      ['Análisis de solvencia', ai.solvencyAnalysis],
      ['Valoración', ai.valuationAnalysis],
      ['Alertas estratégicas', ai.strategicAlerts],
      ['Recomendaciones', ai.prioritizedRecommendations],
    ];
    for (const [title, text] of sections) {
      if (text) ctx += `\n${title}:\n${text}\n`;
    }
  }

  ctx += `
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Usa estos datos para responder cualquier pregunta del usuario sobre la empresa.
Sé concreto, cita números, identifica tendencias y da recomendaciones accionables.`;

  return ctx;
}

// ─── Chat handler ─────────────────────────────────────────────────────────────
// La respuesta se transmite en streaming (onText recibe cada fragmento): una
// respuesta completa de Opus puede tardar más de 30 s, y CloudFront corta las
// peticiones al origen que no envían bytes en ese plazo (504).
export async function chatWithCompany(
  companyId: string,
  message: string,
  history: ChatMessage[],
  onText: (delta: string) => void,
  signal?: AbortSignal,
): Promise<string> {
  const systemPrompt = await buildSystemPrompt(companyId);

  const messages: Anthropic.MessageParam[] = [
    ...history.map(m => ({ role: m.role, content: m.content })),
    { role: 'user', content: message },
  ];

  const stream = client.messages.stream(
    {
      model: 'claude-opus-4-6',
      max_tokens: 8192,
      system: systemPrompt,
      messages,
    },
    { signal },
  );
  stream.on('text', onText);

  const response = await stream.finalMessage();
  const text = response.content
    .filter((b): b is Anthropic.TextBlock => b.type === 'text')
    .map(b => b.text)
    .join('');
  if (!text) throw new Error('El asistente no devolvió ninguna respuesta');
  return text;
}
