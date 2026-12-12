import React, { useState, useEffect } from 'react';
import { Modal } from '../ui/Modal';
import { Input } from '../ui/Input';
import { Button } from '../ui/Button';
import type { Company, CompanySize, CreateCompanyData, UpdateCompanyData } from '../../types/company';
import { INDUSTRY_LIST } from '../../constants/industries';
import { COUNTRIES, CURRENCIES, allowedCurrencies, companyCurrency, normalizeCountryCode, resolveCurrency } from '../../constants/countries';
import { companyService } from '../../services/company.service';
import { FileText, Upload, X, Loader2, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';

// Mismo límite que multer en backend/src/routes/company.routes.ts
const MAX_DEED_SIZE = 50 * 1024 * 1024;

interface CompanyFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (data: CreateCompanyData | UpdateCompanyData) => Promise<void>;
  company?: Company | null;
  title: string;
}

export const CompanyFormModal: React.FC<CompanyFormModalProps> = ({
  isOpen,
  onClose,
  onSubmit,
  company,
  title,
}) => {
  const currentYear = new Date().getFullYear();

  const [formData, setFormData] = useState({
    name: '',
    taxId: '',
    industry: '',
    businessActivity: '',
    companySize: '' as CompanySize | '',
    country: 'CL',
    description: '',
    website: '',
    employees: '',
    foundedYear: '',
    baseYear: currentYear.toString(),
    currency: 'CLP',
  });

  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');

  const [deedFile, setDeedFile] = useState<File | null>(null);
  const [deedName, setDeedName] = useState<string | null>(null);
  const [deedBusy, setDeedBusy] = useState(false);
  const [deedError, setDeedError] = useState('');

  useEffect(() => {
    if (company) {
      setFormData({
        name: company.name,
        taxId: company.taxId || '',
        industry: company.industry || '',
        businessActivity: (company as any).businessActivity || '',
        companySize: (company.companySize as CompanySize | undefined) || '',
        country: normalizeCountryCode(company.country) || 'CL',
        description: company.description || '',
        website: company.website || '',
        employees: company.employees?.toString() || '',
        foundedYear: company.foundedYear?.toString() || '',
        baseYear: company.baseYear.toString(),
        currency: companyCurrency(company),
      });
    } else {
      // Reset form for new company
      setFormData({
        name: '',
        taxId: '',
        industry: '',
        businessActivity: '',
        companySize: '',
        country: 'CL',
        description: '',
        website: '',
        employees: '',
        foundedYear: '',
        baseYear: currentYear.toString(),
        currency: 'CLP',
      });
    }
    setDeedFile(null);
    setDeedName(company?.deedDocumentName || null);
    setDeedError('');
    setError('');
  }, [company, isOpen, currentYear]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    const { name, value } = e.target;
    if (name === 'country') {
      // La moneda se ajusta automáticamente al país seleccionado
      setFormData((prev) => ({ ...prev, country: value, currency: resolveCurrency(value) }));
    } else {
      setFormData((prev) => ({ ...prev, [name]: value }));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setIsLoading(true);

    try {
      const dataToSubmit: any = {
        name: formData.name,
        taxId: formData.taxId || undefined,
        industry: formData.industry || undefined,
        businessActivity: formData.businessActivity || undefined,
        companySize: formData.companySize || undefined,
        country: formData.country || undefined,
        description: formData.description || undefined,
        website: formData.website || undefined,
        employees: formData.employees ? parseInt(formData.employees) : undefined,
        foundedYear: formData.foundedYear ? parseInt(formData.foundedYear) : undefined,
        // El año base solo se fija al crear la empresa; en edición es de solo lectura
        baseYear: company ? undefined : parseInt(formData.baseYear),
        currency: formData.currency || undefined,
      };

      await onSubmit(dataToSubmit);

      if (deedFile && company) {
        setDeedBusy(true);
        try {
          const status = await companyService.uploadDeedDocument(company.id, deedFile);
          if (status === 'PROCESSING') {
            toast.info('Escritura recibida', {
              description:
                'Es un documento escaneado: la estamos leyendo y estará lista para los informes en unos minutos.',
              duration: 8000,
            });
          }
        } catch (err: any) {
          // 413 sin cuerpo JSON = lo rechazó el proxy (nginx) antes de llegar a la API
          setDeedError(
            err.response?.data?.message ||
              (err.response?.status === 413
                ? 'El archivo es demasiado grande para subirlo'
                : 'Error al cargar el documento de escritura'),
          );
          setDeedBusy(false);
          setIsLoading(false);
          return;
        }
        setDeedBusy(false);
      }

      onClose();
    } catch (err: any) {
      setError(err.response?.data?.message || 'Error al guardar la empresa');
    } finally {
      setIsLoading(false);
    }
  };

  const handleRemoveDeed = async () => {
    if (!company) return;
    setDeedBusy(true);
    setDeedError('');
    try {
      await companyService.deleteDeedDocument(company.id);
      setDeedName(null);
      setDeedFile(null);
    } catch (err: any) {
      setDeedError(err.response?.data?.message || 'Error al eliminar el documento de escritura');
    } finally {
      setDeedBusy(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={title} maxWidth="2xl">
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-red-600 text-sm">
            {error}
          </div>
        )}

        {/* Información Básica */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Input
            label="Nombre de la empresa *"
            name="name"
            value={formData.name}
            onChange={handleChange}
            placeholder="Ej: ABC Technologies S.L."
            required
          />

          <Input
            label="RUT de empresa *"
            name="taxId"
            value={formData.taxId}
            onChange={handleChange}
            placeholder="Ej: 76.123.456-7"
            autoComplete="off"
            spellCheck={false}
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label htmlFor="company-industry" className="block text-sm font-medium text-gray-700 mb-1">
              Sector / Industria
            </label>
            <select
              id="company-industry"
              name="industry"
              value={formData.industry}
              onChange={handleChange}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-amber-500 focus:border-transparent"
            >
              <option value="">— Seleccionar industria —</option>
              {INDUSTRY_LIST.map((ind) => (
                <option key={ind} value={ind}>{ind}</option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="company-companySize" className="block text-sm font-medium text-gray-700 mb-1">
              Tamaño de empresa
            </label>
            <select
              id="company-companySize"
              name="companySize"
              value={formData.companySize}
              onChange={handleChange}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-amber-500 focus:border-transparent"
            >
              <option value="">— Seleccionar tamaño —</option>
              <option value="LARGE">Grande</option>
              <option value="MEDIUM">Mediana</option>
              <option value="SMALL">Pequeña</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">

          <div>
            <label htmlFor="company-country" className="block text-sm font-medium text-gray-700 mb-1">
              País
            </label>
            <select
              id="company-country"
              name="country"
              value={formData.country}
              onChange={handleChange}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-amber-500 focus:border-transparent"
            >
              {COUNTRIES.map((c) => (
                <option key={c.code} value={c.code}>{c.name}</option>
              ))}
            </select>
          </div>
        </div>

        {/* Descripción */}
        <div>
          <label htmlFor="company-description" className="block text-sm font-medium text-gray-700 mb-1">
            Descripción
          </label>
          <textarea
            id="company-description"
            name="description"
            value={formData.description}
            onChange={handleChange}
            rows={3}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-amber-500 focus:border-transparent resize-none"
            placeholder="Breve descripción de la empresa…"
          />
        </div>

        {/* Información Adicional */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Input
            label="Sitio web"
            name="website"
            type="url"
            value={formData.website}
            onChange={handleChange}
            placeholder="https://www.ejemplo.com"
          />

          <Input
            label="Número de empleados"
            name="employees"
            type="number"
            min="0"
            value={formData.employees}
            onChange={handleChange}
            placeholder="Ej: 50"
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <Input
            label="Año de fundación"
            name="foundedYear"
            type="number"
            min="1800"
            max={currentYear}
            value={formData.foundedYear}
            onChange={handleChange}
            placeholder={currentYear.toString()}
          />

          <Input
            label="Año base de análisis *"
            name="baseYear"
            type="number"
            min="1900"
            max={currentYear + 1}
            value={formData.baseYear}
            onChange={handleChange}
            required
            readOnly={!!company}
            title={company ? 'El año base no se puede modificar una vez creada la empresa' : undefined}
            className={company ? '!bg-slate-100 !text-slate-600 cursor-not-allowed focus:!ring-0 focus:!border-slate-300' : undefined}
          />

          <div>
            <label htmlFor="company-currency" className="block text-sm font-medium text-gray-700 mb-1">
              Moneda *
            </label>
            <select
              id="company-currency"
              name="currency"
              value={formData.currency}
              onChange={handleChange}
              required
              disabled={allowedCurrencies(formData.country).length <= 1}
              title="La moneda se ajusta automáticamente según el país"
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-amber-500 focus:border-transparent disabled:bg-gray-100 disabled:text-gray-700"
            >
              {CURRENCIES.filter((c) => allowedCurrencies(formData.country).includes(c.code)).map((c) => (
                <option key={c.code} value={c.code}>{c.code} ({c.symbol}) — {c.name}</option>
              ))}
            </select>
            <p className="text-xs text-gray-500 mt-1">Se ajusta automáticamente según el país.</p>
          </div>
        </div>

        {/* Documento de escritura de la empresa */}
        {company && (
          <div className="border-t border-gray-200 pt-4">
            <label className="block text-sm font-medium text-gray-700 mb-1">
              Documento de escritura de la empresa
            </label>
            <p className="text-xs text-gray-500 mb-2">
              La IA lo usará como contexto al momento de generar los informes.
            </p>

            {deedError && (
              <div className="mb-2 p-2 bg-red-50 border border-red-200 rounded-lg text-red-600 text-xs">
                {deedError}
              </div>
            )}

            {deedName && !deedFile ? (
              <div className="flex items-center justify-between gap-3 px-3 py-2 border border-gray-300 rounded-lg bg-gray-50">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileText className="w-4 h-4 text-amber-600 flex-shrink-0" />
                    <span className="text-sm text-gray-700 truncate">{deedName}</span>
                  </div>
                  {company.deedDocumentStatus === 'PROCESSING' && (
                    <p className="mt-1 flex items-center gap-1 text-xs text-blue-600">
                      <Loader2 className="w-3 h-3 animate-spin flex-shrink-0" />
                      Leyendo escritura escaneada… puede tardar unos minutos.
                    </p>
                  )}
                  {company.deedDocumentStatus === 'FAILED' && (
                    <p className="mt-1 flex items-start gap-1 text-xs text-red-600">
                      <AlertTriangle className="w-3 h-3 mt-0.5 flex-shrink-0" />
                      {company.deedDocumentError || 'No se pudo leer el documento.'} Elimínelo y vuelva a subirlo.
                    </p>
                  )}
                  {company.deedDocumentStatus === 'READY' && (
                    <p className="mt-1 flex items-center gap-1 text-xs text-emerald-600">
                      <CheckCircle2 className="w-3 h-3 flex-shrink-0" />
                      Listo para usar en los informes.
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleRemoveDeed}
                  disabled={deedBusy}
                  className="text-gray-400 hover:text-red-600 disabled:opacity-50 flex-shrink-0"
                  aria-label="Eliminar documento de escritura"
                  title="Eliminar documento"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <label className="flex items-center gap-2 px-3 py-2 border border-dashed border-gray-300 rounded-lg cursor-pointer hover:border-amber-400 hover:bg-amber-50/40 transition-colors">
                <Upload className="w-4 h-4 text-gray-400 flex-shrink-0" />
                <span className="text-sm text-gray-600 truncate">
                  {deedFile ? deedFile.name : 'Seleccionar archivo (PDF o TXT, máx. 50 MB)'}
                </span>
                <input
                  type="file"
                  accept="application/pdf,text/plain"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0] || null;
                    if (file && file.size > MAX_DEED_SIZE) {
                      setDeedError('El archivo supera el tamaño máximo de 50 MB');
                      setDeedFile(null);
                      e.target.value = '';
                      return;
                    }
                    setDeedError('');
                    setDeedFile(file);
                  }}
                />
              </label>
            )}
          </div>
        )}

        {/* Botones */}
        <div className="flex justify-end gap-3 pt-4 border-t border-gray-200">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={isLoading}
          >
            Cancelar
          </Button>
          <Button type="submit" isLoading={isLoading}>
            {company ? 'Actualizar' : 'Crear'} Empresa
          </Button>
        </div>
      </form>
    </Modal>
  );
};
