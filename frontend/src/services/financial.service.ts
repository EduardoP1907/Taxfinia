import api from './api';
import type {
  FiscalYear,
  CreateFiscalYearData,
  BalanceSheet,
  CreateBalanceSheetData,
  IncomeStatement,
  CreateIncomeStatementData,
  CashFlow,
  CreateCashFlowData,
  AdditionalData,
  CreateAdditionalDataData,
} from '../types/financial';
import type { YearContext } from '../types/company';

export const financialService = {
  // Fiscal Years
  async getFiscalYears(companyId: string): Promise<FiscalYear[]> {
    const response = await api.get(`/financial/companies/${companyId}/fiscal-years`);
    return response.data.data;
  },

  async getFiscalYear(companyId: string, year: number): Promise<FiscalYear> {
    const response = await api.get(`/financial/companies/${companyId}/fiscal-years/${year}`);
    return response.data.data;
  },

  async createFiscalYear(companyId: string, data: CreateFiscalYearData): Promise<FiscalYear> {
    const response = await api.post(`/financial/companies/${companyId}/fiscal-years`, data);
    return response.data.data;
  },

  /** Confirma el ejercicio anual como cerrado: mueve el año de trabajo de la empresa. */
  async closeFiscalYear(fiscalYearId: string): Promise<{ year: number; yearContext: YearContext }> {
    const response = await api.post(`/financial/fiscal-years/${fiscalYearId}/close`);
    return response.data.data;
  },

  /** Revierte un cierre hecho por error (no se puede si el ejercicio ya está consolidado). */
  async reopenFiscalYear(fiscalYearId: string): Promise<{ year: number; yearContext: YearContext }> {
    const response = await api.delete(`/financial/fiscal-years/${fiscalYearId}/close`);
    return response.data.data;
  },

  /** Elimina un ejercicio anual (primero o último) con todos sus datos. */
  async deleteFiscalYear(fiscalYearId: string): Promise<{ year: number; yearContext: YearContext }> {
    const response = await api.delete(`/financial/fiscal-years/${fiscalYearId}`);
    return response.data.data;
  },

  async getAnnualFiscalYears(companyId: string): Promise<FiscalYear[]> {
    const all = await financialService.getFiscalYears(companyId);
    return all.filter((fy: any) => (fy.quarter ?? 0) === 0 && (fy.month ?? 0) === 0);
  },

  // Balance Sheet
  async getBalanceSheet(fiscalYearId: string): Promise<BalanceSheet | null> {
    try {
      const response = await api.get(`/financial/fiscal-years/${fiscalYearId}/balance-sheet`);
      return response.data.data;
    } catch (error: any) {
      if (error.response?.status === 404) {
        return null;
      }
      throw error;
    }
  },

  async createOrUpdateBalanceSheet(
    fiscalYearId: string,
    data: CreateBalanceSheetData
  ): Promise<BalanceSheet> {
    const response = await api.post(`/financial/fiscal-years/${fiscalYearId}/balance-sheet`, data);
    return response.data.data;
  },

  // Income Statement
  async getIncomeStatement(fiscalYearId: string): Promise<IncomeStatement | null> {
    try {
      const response = await api.get(`/financial/fiscal-years/${fiscalYearId}/income-statement`);
      return response.data.data;
    } catch (error: any) {
      if (error.response?.status === 404) {
        return null;
      }
      throw error;
    }
  },

  async createOrUpdateIncomeStatement(
    fiscalYearId: string,
    data: CreateIncomeStatementData
  ): Promise<IncomeStatement> {
    const response = await api.post(`/financial/fiscal-years/${fiscalYearId}/income-statement`, data);
    return response.data.data;
  },

  // Cash Flow
  async getCashFlow(fiscalYearId: string): Promise<CashFlow | null> {
    try {
      const response = await api.get(`/financial/fiscal-years/${fiscalYearId}/cash-flow`);
      return response.data.data;
    } catch (error: any) {
      if (error.response?.status === 404) {
        return null;
      }
      throw error;
    }
  },

  async createOrUpdateCashFlow(
    fiscalYearId: string,
    data: CreateCashFlowData
  ): Promise<CashFlow> {
    const response = await api.post(`/financial/fiscal-years/${fiscalYearId}/cash-flow`, data);
    return response.data.data;
  },

  // Additional Data
  async getAdditionalData(fiscalYearId: string): Promise<AdditionalData | null> {
    try {
      const response = await api.get(`/financial/fiscal-years/${fiscalYearId}/additional-data`);
      return response.data.data;
    } catch (error: any) {
      if (error.response?.status === 404) {
        return null;
      }
      throw error;
    }
  },

  async createOrUpdateAdditionalData(
    fiscalYearId: string,
    data: CreateAdditionalDataData
  ): Promise<AdditionalData> {
    const response = await api.post(`/financial/fiscal-years/${fiscalYearId}/additional-data`, data);
    return response.data.data;
  },
};

export default financialService;
