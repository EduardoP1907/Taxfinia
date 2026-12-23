import prisma from '../config/database';
import { Prisma } from '@prisma/client';
import type { ParsedImportData } from '../utils/excel-import';
import { AccessError, MAX_ANNUAL_YEARS, assertAnnualYearWritable } from './access.service';

// Helper para convertir objetos Prisma Decimal a números
function convertDecimalsToNumbers(data: any): any {
  if (data === null || data === undefined) {
    return data;
  }

  const cleanData: any = {};
  for (const [key, value] of Object.entries(data)) {
    if (value && typeof value === 'object' && 's' in value && 'e' in value && 'd' in value) {
      // Es un Prisma Decimal, convertir a número
      const decimal = value as { s: number; e: number; d: number[] };
      const sign = decimal.s;
      const exponent = decimal.e;
      const digits = decimal.d;

      // Reconstruir el número desde el Decimal
      let num = 0;
      for (let i = 0; i < digits.length; i++) {
        num = num * 10000000 + digits[i];
      }
      num = num * Math.pow(10, exponent - (digits.length - 1) * 7);
      num = num * sign;

      cleanData[key] = num;
    } else {
      cleanData[key] = value;
    }
  }
  return cleanData;
}

export const financialService = {
  // ============= FISCAL YEARS =============

  /**
   * Obtener todos los años fiscales de una empresa
   */
  async getFiscalYears(companyId: string, userId: string) {
    // Verificar que la empresa pertenece al usuario
    const company = await prisma.company.findFirst({
      where: { id: companyId, userId, deletedAt: null },
    });

    if (!company) {
      throw new Error('Empresa no encontrada');
    }

    return await prisma.fiscalYear.findMany({
      where: { companyId },
      orderBy: { year: 'desc' },
      include: {
        balanceSheet: true,
        incomeStatement: true,
        cashFlow: true,
        additionalData: true,
      },
    });
  },

  /**
   * Crear un nuevo año fiscal
   * @param quarter 0=anual/mensual, 1-3=trimestral (T1/T2/T3)
   * @param month   0=no mensual, 1-12=mes específico dentro del año
   */
  async createFiscalYear(companyId: string, userId: string, data: { year: number; quarter?: number; month?: number; startDate?: Date; endDate?: Date }) {
    const company = await prisma.company.findFirst({
      where: { id: companyId, userId, deletedAt: null },
    });

    if (!company) {
      throw new Error('Empresa no encontrada');
    }

    const quarter = data.quarter ?? 0;
    const month   = data.month ?? 0;

    const existing = await prisma.fiscalYear.findFirst({
      where: { companyId, year: data.year, quarter, month },
    });

    if (existing) {
      return existing;
    }

    // Ejercicios anuales: máximo MAX_ANNUAL_YEARS por empresa y siempre consecutivos
    if (quarter === 0 && month === 0) {
      const years = (await prisma.fiscalYear.findMany({
        where: { companyId, quarter: 0, month: 0 },
        select: { year: true },
      })).map(r => r.year);
      if (years.length >= MAX_ANNUAL_YEARS) {
        throw new AccessError(`Ya tienes los ${MAX_ANNUAL_YEARS} ejercicios permitidos. Elimina el más antiguo para agregar otro.`, 400);
      }
      if (years.length > 0 && data.year !== Math.max(...years) + 1 && data.year !== Math.min(...years) - 1) {
        throw new AccessError('Los ejercicios deben ser consecutivos: solo puedes agregar el año siguiente al último o el anterior al primero.', 400);
      }
    }

    return await prisma.fiscalYear.create({
      data: {
        companyId,
        year: data.year,
        quarter,
        month,
        startDate: data.startDate,
        endDate: data.endDate,
      },
    });
  },

  /**
   * Obtener años fiscales trimestrales de una empresa
   */
  async getQuarterlyFiscalYears(companyId: string, userId: string) {
    const company = await prisma.company.findFirst({
      where: { id: companyId, userId, deletedAt: null },
    });
    if (!company) throw new Error('Empresa no encontrada');

    return await prisma.fiscalYear.findMany({
      where: { companyId, quarter: { gt: 0 } },
      orderBy: [{ year: 'desc' }, { quarter: 'desc' }],
      include: { balanceSheet: true, incomeStatement: true, cashFlow: true, additionalData: true },
    });
  },

  // ============= BALANCE SHEET =============

  /**
   * Obtener balance de un año fiscal
   */
  async getBalanceSheet(fiscalYearId: string, userId: string) {
    // Verificar que el año fiscal pertenece a una empresa del usuario
    const fiscalYear = await prisma.fiscalYear.findFirst({
      where: {
        id: fiscalYearId,
        company: { userId, deletedAt: null },
      },
      include: { balanceSheet: true },
    });

    if (!fiscalYear) {
      throw new Error('Año fiscal no encontrado');
    }

    return fiscalYear.balanceSheet;
  },

  /**
   * Crear o actualizar balance
   */
  async upsertBalanceSheet(fiscalYearId: string, userId: string, data: any) {
    // Verificar que el año fiscal pertenece a una empresa del usuario
    const fiscalYear = await prisma.fiscalYear.findFirst({
      where: {
        id: fiscalYearId,
        company: { userId, deletedAt: null },
      },
    });

    if (!fiscalYear) {
      throw new Error('Año fiscal no encontrado');
    }

    // Limpiar datos: remover campos que no deben estar en el upsert
    const { id, fiscalYearId: _, createdAt, updatedAt, fiscalYear: __, ...dirtyData } = data;

    // Convertir Decimals a números
    const cleanData = convertDecimalsToNumbers(dirtyData);

    // Usar upsert de Prisma
    return await prisma.balanceSheet.upsert({
      where: { fiscalYearId },
      create: {
        ...cleanData,
        fiscalYearId,
      },
      update: cleanData,
    });
  },

  // ============= INCOME STATEMENT =============

  /**
   * Obtener cuenta de P&G de un año fiscal
   */
  async getIncomeStatement(fiscalYearId: string, userId: string) {
    const fiscalYear = await prisma.fiscalYear.findFirst({
      where: {
        id: fiscalYearId,
        company: { userId, deletedAt: null },
      },
      include: { incomeStatement: true },
    });

    if (!fiscalYear) {
      throw new Error('Año fiscal no encontrado');
    }

    return fiscalYear.incomeStatement;
  },

  /**
   * Crear o actualizar cuenta de P&G
   */
  async upsertIncomeStatement(fiscalYearId: string, userId: string, data: any) {
    const fiscalYear = await prisma.fiscalYear.findFirst({
      where: {
        id: fiscalYearId,
        company: { userId, deletedAt: null },
      },
    });

    if (!fiscalYear) {
      throw new Error('Año fiscal no encontrado');
    }

    // Limpiar datos: remover campos que no deben estar en el upsert
    const { id, fiscalYearId: _, createdAt, updatedAt, fiscalYear: __, ...dirtyData } = data;

    // Convertir Decimals a números
    const cleanData = convertDecimalsToNumbers(dirtyData);

    return await prisma.incomeStatement.upsert({
      where: { fiscalYearId },
      create: {
        ...cleanData,
        fiscalYearId,
      },
      update: cleanData,
    });
  },

  // ============= CASH FLOW =============

  /**
   * Obtener flujos de efectivo de un año fiscal
   */
  async getCashFlow(fiscalYearId: string, userId: string) {
    const fiscalYear = await prisma.fiscalYear.findFirst({
      where: {
        id: fiscalYearId,
        company: { userId, deletedAt: null },
      },
      include: { cashFlow: true },
    });

    if (!fiscalYear) {
      throw new Error('Año fiscal no encontrado');
    }

    return fiscalYear.cashFlow;
  },

  /**
   * Crear o actualizar flujos de efectivo
   */
  async upsertCashFlow(fiscalYearId: string, userId: string, data: any) {
    const fiscalYear = await prisma.fiscalYear.findFirst({
      where: {
        id: fiscalYearId,
        company: { userId, deletedAt: null },
      },
    });

    if (!fiscalYear) {
      throw new Error('Año fiscal no encontrado');
    }

    // Limpiar datos: remover campos que no deben estar en el upsert
    const { id, fiscalYearId: _, createdAt, updatedAt, fiscalYear: __, ...dirtyData } = data;

    // Convertir Decimals a números
    const cleanData = convertDecimalsToNumbers(dirtyData);

    return await prisma.cashFlow.upsert({
      where: { fiscalYearId },
      create: {
        ...cleanData,
        fiscalYearId,
      },
      update: cleanData,
    });
  },

  // ============= ADDITIONAL DATA =============

  /**
   * Obtener datos adicionales de un año fiscal
   */
  async getAdditionalData(fiscalYearId: string, userId: string) {
    const fiscalYear = await prisma.fiscalYear.findFirst({
      where: {
        id: fiscalYearId,
        company: { userId, deletedAt: null },
      },
      include: { additionalData: true },
    });

    if (!fiscalYear) {
      throw new Error('Año fiscal no encontrado');
    }

    return fiscalYear.additionalData;
  },

  /**
   * Crear o actualizar datos adicionales
   */
  async upsertAdditionalData(fiscalYearId: string, userId: string, data: any) {
    const fiscalYear = await prisma.fiscalYear.findFirst({
      where: {
        id: fiscalYearId,
        company: { userId, deletedAt: null },
      },
    });

    if (!fiscalYear) {
      throw new Error('Año fiscal no encontrado');
    }

    // Limpiar datos: remover campos que no deben estar en el upsert
    const { id, fiscalYearId: _, createdAt, updatedAt, fiscalYear: __, ...dirtyData } = data;

    // Convertir Decimals a números
    const cleanData = convertDecimalsToNumbers(dirtyData);

    return await prisma.additionalData.upsert({
      where: { fiscalYearId },
      create: {
        ...cleanData,
        fiscalYearId,
      },
      update: cleanData,
    });
  },

  // ============= SUMMARY / ANALYSIS =============

  /**
   * Obtener resumen completo de un año fiscal
   */
  async getFiscalYearSummary(fiscalYearId: string, userId: string) {
    const fiscalYear = await prisma.fiscalYear.findFirst({
      where: {
        id: fiscalYearId,
        company: { userId, deletedAt: null },
      },
      include: {
        company: true,
        balanceSheet: true,
        incomeStatement: true,
        cashFlow: true,
        additionalData: true,
      },
    });

    if (!fiscalYear) {
      throw new Error('Año fiscal no encontrado');
    }

    return fiscalYear;
  },

  // ============= IMPORT =============

  async importFinancialData(companyId: string, userId: string, parsed: ParsedImportData) {
    const company = await prisma.company.findFirst({
      where: { id: companyId, userId, deletedAt: null },
    });
    if (!company) throw new Error('Empresa no encontrada');

    const results: { year: number; created: boolean }[] = [];

    // Validar TODOS los años antes de escribir (ventana de años y ejercicios
    // consolidados): o se importa el archivo completo, o nada.
    for (const year of parsed.years) {
      const existing = await prisma.fiscalYear.findFirst({
        where: { companyId, year, quarter: 0, month: 0 },
        select: { consolidatedAt: true },
      });
      await assertAnnualYearWritable(userId, year, existing);
    }

    for (const year of parsed.years) {
      const yearData = parsed.byYear[year];

      // Upsert annual FiscalYear (quarter = 0, month = 0)
      let fy = await prisma.fiscalYear.findFirst({ where: { companyId, year, quarter: 0, month: 0 } });
      if (!fy) {
        fy = await prisma.fiscalYear.create({ data: { companyId, year, quarter: 0, month: 0 } });
      }
      const fyId = fy.id;
      const created = !fy.createdAt || fy.createdAt > new Date(Date.now() - 2000);

      if (Object.keys(yearData.balance).length > 0) {
        await prisma.balanceSheet.upsert({
          where: { fiscalYearId: fyId },
          create: { ...yearData.balance, fiscalYearId: fyId },
          update: yearData.balance,
        });
      }

      if (Object.keys(yearData.income).length > 0) {
        await prisma.incomeStatement.upsert({
          where: { fiscalYearId: fyId },
          create: { ...yearData.income, fiscalYearId: fyId },
          update: yearData.income,
        });
      }

      if (Object.keys(yearData.cashflow).length > 0) {
        await prisma.cashFlow.upsert({
          where: { fiscalYearId: fyId },
          create: { ...yearData.cashflow, fiscalYearId: fyId },
          update: yearData.cashflow,
        });
      }

      if (Object.keys(yearData.additional).length > 0) {
        await prisma.additionalData.upsert({
          where: { fiscalYearId: fyId },
          create: { ...yearData.additional, fiscalYearId: fyId },
          update: yearData.additional,
        });
      }

      results.push({ year, created });
    }

    return results;
  },
};
