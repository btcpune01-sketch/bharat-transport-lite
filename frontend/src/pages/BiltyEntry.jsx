import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import api from '../api';

// ===== BRANCH CONFIG =====
const DEFAULT_BRANCHES = [
  { id: 'ADMIN', slug: 'admin', name: 'Admin - Rajgarh (Head Office)', prefix: 'BTC-', start: 12316, lastKnown: 12315 },
  { id: 'AHMEDABAD', slug: 'ahmedabad', name: 'Ahmedabad Branch', prefix: 'BTC-', start: 13085, lastKnown: 13084 },
  { id: 'DELHI', slug: 'delhi', name: 'Delhi Branch', prefix: 'BTC-', start: 14001, lastKnown: 14000 },
  { id: 'WAGHOLI', slug: 'wagholi', name: 'Wagholi Branch', prefix: 'BTC-', start: 15001, lastKnown: 15000 },
];
const slugify = (s) => String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
export const addNewBranch = (name, start) => {
  const list = JSON.parse(localStorage.getItem('btc_branches') || '[]');
  const id = slugify(name).toUpperCase().replace(/-/g, '_');
  const nb = { id, slug: slugify(name), name: name + ' Branch', prefix: 'BTC-', start: Number(start), lastKnown: Number(start) - 1 };
  if (!list.find(b => b.id === id)) list.push(nb);
  localStorage.setItem('btc_branches', JSON.stringify(list));
  return nb;
};
const getBranches = () => {
  let custom = [];
  try { custom = JSON.parse(localStorage.getItem('btc_branches') || '[]'); } catch {}
  const all = [...DEFAULT_BRANCHES];
  custom.forEach(c => { if (!all.find(b => b.id === c.id)) all.push(c); });
  return all;
};
const getBranchBySlug = (slug) => {
  const all = getBranches();
  return all.find(b => b.slug === slugify(slug)) || all.find(b => b.id === String(slug || '').toUpperCase()) || all[0];
};
const getBranchById = (id) => getBranches().find(b => b.id === id) || getBranches()[0];

const getParties = () => { try { return JSON.parse(localStorage.getItem('btc_parties') || '[]'); } catch { return []; } };
const savePartyIfNew = (p) => {
  if (!p.name) return null;
  const list = getParties();
  const found = list.find(x => (x.name || '').toLowerCase().trim() === p.name.toLowerCase().trim());
  if (found) return found;
  const code = `BTC-P-${String(list.length + 1).padStart(3, '0')}`;
  const np = { code, name: p.name, address: p.address || '', gst: p.gst || '' };
  list.push(np); localStorage.setItem('btc_parties', JSON.stringify(list));
  return np;
};

const ROUTE_CITY_CODES_KEY = 'btc_route_city_codes';
const getRouteCityCodes = () => {
  try {
    const stored = JSON.parse(localStorage.getItem(ROUTE_CITY_CODES_KEY) || '{}');
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  } catch {
    return {};
  }
};
const routeCodeForCity = (cityName, codes) => {
  const city = String(cityName || '').trim().toUpperCase();
  if (!city) return '';
  const existing = Object.entries(codes).find(([, name]) => String(name || '').trim().toUpperCase() === city);
  if (existing) return existing[0];
  const base = city.replace(/[^A-Z]/g, '').slice(0, 3);
  if (!base) return '';
  if (!codes[base]) return base;
  for (let suffix = 1; ; suffix += 1) {
    const candidate = `${base}${suffix}`;
    if (!codes[candidate]) return candidate;
  }
};
const saveRouteCityCode = (code, cityName) => {
  const normalizedCode = String(code || '').trim().toUpperCase();
  const normalizedCity = String(cityName || '').trim().toUpperCase();
  if (!normalizedCode || !normalizedCity) return;
  const codes = getRouteCityCodes();
  Object.entries(codes).forEach(([savedCode, savedCity]) => {
    if (String(savedCity || '').trim().toUpperCase() === normalizedCity && savedCode !== normalizedCode) {
      delete codes[savedCode];
    }
  });
  codes[normalizedCode] = normalizedCity;
  localStorage.setItem(ROUTE_CITY_CODES_KEY, JSON.stringify(codes));
};

const getUsedNumbers = (branchId) => {
  const set = new Set();
  try {
    const drafts = JSON.parse(localStorage.getItem('bilty_drafts') || '[]');
    drafts.filter(d => d.branch_id === branchId).forEach(d => { const n = parseInt(String(d.lr_no || '').replace(/\D/g, '') || '0', 10); if (n) set.add(n); });
    const saved = JSON.parse(localStorage.getItem('btc_used_lr_' + branchId) || '[]');
    saved.forEach(n => set.add(Number(n)));
  } catch {}
  return set;
};
const getNextLR = (branchId, extraUsed = []) => {
  const b = getBranchById(branchId);
  const used = getUsedNumbers(branchId);
  extraUsed.forEach(n => used.add(Number(n)));
  for (let n = b.start; n <= b.start + 10000; n++) {
    if (!used.has(n)) return `${b.prefix}${n}`;
  }
  return `${b.prefix}${b.start}`;
};
const markLRUsed = (branchId, lrNo) => {
  const n = parseInt(String(lrNo || '').replace(/\D/g, '') || '0', 10);
  if (!n) return;
  const key = 'btc_used_lr_' + branchId;
  const arr = JSON.parse(localStorage.getItem(key) || '[]');
  if (!arr.includes(n)) arr.push(n);
  localStorage.setItem(key, JSON.stringify(arr));
  const all = JSON.parse(localStorage.getItem('btc_last_lr') || '{}');
  all[branchId] = Math.max(all[branchId] || 0, n);
  localStorage.setItem('btc_last_lr', JSON.stringify(all));
};
export const freeLRNumber = (branchId, lrNo) => {
  const n = parseInt(String(lrNo || '').replace(/\D/g, '') || '0', 10);
  const key = 'btc_used_lr_' + branchId;
  const arr = JSON.parse(localStorage.getItem(key) || '[]').filter(x => Number(x) !== n);
  localStorage.setItem(key, JSON.stringify(arr));
};

const Field = ({ label, name, value, onChange, onBlur, onFocus, type = 'text', inputMode, placeholder = '', readOnly = false, disabled = false }) => (
  <label className="flex flex-col gap-1 text-sm font-bold">
    <span>{label}</span>
    <input type={type} name={name} value={value ?? ''} onChange={onChange} onBlur={onBlur} onFocus={onFocus} inputMode={inputMode} placeholder={placeholder} readOnly={readOnly} disabled={disabled}
      className={`border border-gray-300 p-2 rounded font-normal w-full ${readOnly || disabled ? 'bg-gray-100 cursor-not-allowed' : 'bg-white'}`} />
  </label>
);
const SelectField = ({ label, name, value, onChange, children }) => (
  <label className="flex flex-col gap-1 text-sm font-bold">
    <span>{label}</span>
    <select name={name} value={value ?? ''} onChange={onChange} className="border border-gray-300 p-2 rounded font-normal bg-white w-full">{children}</select>
  </label>
);
const AddressField = ({ label, name, value, onChange, placeholder = '' }) => {
  const ref = useRef(null);
  useEffect(() => { if (ref.current) { ref.current.style.height = 'auto'; ref.current.style.height = Math.max(56, ref.current.scrollHeight) + 'px'; } }, [value]);
  return (
    <label className="flex flex-col gap-1 text-sm font-bold">
      <span>{label}</span>
      <textarea ref={ref} name={name} value={value ?? ''} onChange={onChange} placeholder={placeholder} rows={2}
        className="border border-gray-300 p-2 rounded font-normal bg-white resize-none overflow-hidden min-h-[56px] w-full" />
    </label>
  );
};

const billedPartyFieldForBasis = (basis) => {
  const normalized = String(basis || '').trim().toUpperCase().replace(/[\s_-]+/g, '_');
  if (normalized === 'TO_PAY' || normalized === '1') return 'consignee_name';
  if (['TO_BE_BILLED', 'TO_BB', 'TBB', 'TO_BE_BILL', '2', 'PAID', '3'].includes(normalized)) return 'consignor_name';
  return '';
};

const formatIndianAmount = (value) => {
  const raw = String(value ?? '').replace(/,/g, '').replace(/\/-$/, '');
  const match = raw.match(/^(\d*)(?:\.(\d*))?$/);
  if (!match || !match[1]) return '';
  const integer = match[1].replace(/^0+(?=\d)/, '');
  const grouped = integer.length > 3
    ? `${integer.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${integer.slice(-3)}`
    : integer;
  return `${grouped}${match[2] !== undefined ? `.${match[2]}` : ''}/-`;
};

const normalizeInvoiceValue = (value) => {
  const raw = String(value ?? '').replace(/,/g, '').replace(/\/-$/, '').replace(/[^\d.]/g, '');
  const decimalIndex = raw.indexOf('.');
  return decimalIndex < 0 ? raw : `${raw.slice(0, decimalIndex + 1)}${raw.slice(decimalIndex + 1).replace(/\./g, '')}`;
};

const emptyForm = {
  branch_id: 'ADMIN', lr_no: '', lr_date: new Date().toISOString().slice(0, 10),
  from_code: '', from_name: '', to_code: '', to_name: '', delivery_type: 'DOOR DELIVERY',
  unloading_party_mobile: '', delivery_godown_address: '', lorry_no: '', driver_mobile: '', pickup_address: '',
  consignor_name: '', consignor_address: '', consignor_gst: '', consignor_code: '', invoice_no: '', invoice_date: '',
  consignee_name: '', consignee_address: '', consignee_gst: '', consignee_code: '', po_no: '', po_date: '',
  no_of_packages: '', method_of_packing: '', hsn_code: '', description: '',
  length: '', width: '', height: '', no_of_pkgs_dimension: '', total_cft: '',
  eway_bill_no: '', eway_valid_upto: '', actual_weight: '', charged_weight: '', rate: '',
  distance_kms: '', private_marks: '', load_type: 'FULL LOAD', risk_type: 'OWNER RISK', delay_days: '',
  issuing_office: '', insurance_company: '', policy_no: '', insurance_date: '', insurance_amount: '',
  freight: '', aoc_amount: '', eov_charges: '', cover_charges: '', material_mgmt_ch: '',
  collection_charges: '', door_dly_charges: '', pass_cc_charges: '', enroute_charges: '', statistical_charges: '', misc_charges: '',
  grand_total: '', declared_value: '', invoice_value: '', basis_of_booking: 'TO_PAY', billed_at: '', gst_through: 'CONSIGNEE',
  includeMR: false, mr_party_name: '', mr_amount: '', mr_payment_mode: 'Cash', mr_remarks: '', rv_no: '', rv_dt: '', rv_am: '',
};

const BiltyEntry = () => {
  const { branchSlug, branch, id } = useParams();
  const slugFromUrl = (() => {
    const full = window.location.hash || window.location.pathname || '';
    const parts = full.replace('#', '').split('/').filter(Boolean);
    const idx = parts.findIndex(p => p.toLowerCase() === 'branch');
    if (idx >= 0 && parts[idx + 1]) return parts[idx + 1].toLowerCase();
    return String(branchSlug || branch || 'admin').toLowerCase();
  })();
  const urlBranch = getBranchBySlug(slugFromUrl);
  const navigate = useNavigate();
  const editId = id && id !== 'new' ? id : null;
  const isEdit = !!editId;
  const isAdminUrl = slugFromUrl === 'admin' && urlBranch.id === 'ADMIN';

  const [BRANCHES] = useState(getBranches());
  const [form, setForm] = useState({ ...emptyForm, branch_id: urlBranch.id });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [parties, setParties] = useState(getParties());
  const [showConsignorList, setShowConsignorList] = useState(false);
  const [showConsigneeList, setShowConsigneeList] = useState(false);
  const [loadingEdit, setLoadingEdit] = useState(isEdit);
  const [serverUsed, setServerUsed] = useState([]);
  const [invoiceFocused, setInvoiceFocused] = useState(false);

  const branchName = (getBranchById(form.branch_id) || {}).name || urlBranch.name;

  // ✅ FINAL FIX 1 - Branch wala Server ko bulayega hi nahi, sirf Admin bulayega
  // Isse Console me 403 / This endpoint is not available wala error aayega hi nahi
  useEffect(() => {
    if (!isAdminUrl) { setServerUsed([]); return; }
    const bid = form.branch_id;
    api.get(`/consignments?branch_id=${bid}`).then(r => {
      const list = r.data?.data || r.data || [];
      if (Array.isArray(list)) setServerUsed(list.map(x => parseInt(String(x.lr_no || '').replace(/\D/g, '') || '0', 10)).filter(Boolean));
    }).catch(() => {});
    // eslint-disable-next-line
  }, [form.branch_id, slugFromUrl, isAdminUrl]);

  useEffect(() => {
    if (!isEdit) {
      setForm(p => ({ ...p, branch_id: urlBranch.id, lr_no: getNextLR(urlBranch.id, serverUsed) }));
      return;
    }
    setLoadingEdit(true);
    const drafts = JSON.parse(localStorage.getItem('bilty_drafts') || '[]');
    const localD = drafts.find(x => String(x.localDraftId || x.lr_no) === String(editId) || String(x.lr_no) === String(editId));
    if (localD?.lr_no) {
      setForm(p => ({ ...emptyForm, ...localD, invoice_value: localD.invoice_value || localD.declared_value || '' }));
      setLoadingEdit(false);
      return;
    }
    // Edit me bhi - Branch wala Server ko nahi bulayega
    if (!isAdminUrl) { setError('Bilty load nahi hui'); setLoadingEdit(false); return; }
    api.get(`/consignments/${editId}`).then(r => {
      const d = r.data?.data || r.data || {};
      const mr = d.mrData || d.mr_data || {};
      const invVal = d.invoice_value || d.declared_value || '';
      setForm(p => ({
        ...emptyForm, ...d,
        branch_id: d.branch_id || urlBranch.id,
        includeMR: d.includeMR || !!mr.party_name || !!d.mr_party_name,
        mr_party_name: d.mr_party_name || mr.party_name || '',
        mr_amount: d.mr_amount || mr.amount || '',
        mr_payment_mode: d.mr_payment_mode || mr.payment_mode || 'Cash',
        mr_remarks: d.mr_remarks || mr.remarks || '',
        method_of_packing: d.method_of_packing || d.package_type || '',
        description: d.description || d.material_desc || '',
        actual_weight: d.actual_weight || d.act_wt || '',
        charged_weight: d.charged_weight || d.chg_wt || '',
        rate: d.rate || d.freight_rate || '',
        total_cft: d.total_cft || d.total_cft_cmt || d.cft_cmt || '',
        aoc_amount: d.aoc_amount || d.aoc_percent || '',
        material_mgmt_ch: d.material_mgmt_ch || d.material_charges || '',
        pass_cc_charges: d.pass_cc_charges || d.with_pass_charges || '',
        declared_value: invVal, invoice_value: invVal,
      }));
    }).catch(() => { setError('Bilty load nahi hui'); }).finally(() => setLoadingEdit(false));
    // eslint-disable-next-line
  }, [editId, slugFromUrl]);

  const handleBranchChange = (e) => {
    if (!isAdminUrl) return;
    const bid = e.target.value;
    if (!isEdit) setForm(p => ({ ...p, branch_id: bid, lr_no: getNextLR(bid, serverUsed) }));
    else setForm(p => ({ ...p, branch_id: bid }));
  };

  const handleChange = (e) => {
    const { name, value, type, checked } = e.target;
    if (name === 'branch_id' && !isAdminUrl) return;
    let v = value;
    if (['consignor_name', 'consignee_name', 'consignor_gst', 'consignee_gst', 'from_name', 'to_name', 'from_code', 'to_code', 'lorry_no', 'method_of_packing', 'mr_party_name'].includes(name)) v = value.toUpperCase();
    setForm(p => {
      const next = { ...p, [name]: type === 'checkbox' ? checked : v };
      if (name === 'declared_value') next.invoice_value = v;
      if (name === 'invoice_value') {
        v = normalizeInvoiceValue(v);
        next.invoice_value = v;
        next.declared_value = v;
      }
      const billedPartyField = billedPartyFieldForBasis(next.basis_of_booking);
      if (name === billedPartyField) next.billed_at = next[name];
      if (name === 'from_name') next.from_code = routeCodeForCity(v, getRouteCityCodes());
      if (name === 'to_name') next.to_code = routeCodeForCity(v, getRouteCityCodes());
      if (name === 'from_code' || name === 'to_code') {
        const cityName = Object.entries(getRouteCityCodes()).find(([code]) => code.toUpperCase() === v.trim().toUpperCase())?.[1];
        if (cityName) next[name === 'from_code' ? 'from_name' : 'to_name'] = cityName;
      }
      if (name === 'basis_of_booking') {
        const basis = String(v).trim().toUpperCase();
        const billedPartyField = billedPartyFieldForBasis(basis);
        next.billed_at = billedPartyField ? next[billedPartyField] : '';
        if (basis === 'TO_PAY' || basis === 'TO PAY') next.gst_through = 'CONSIGNEE';
        else if (basis === 'TO_BE_BILLED' || basis === 'TO BE BILLED' || basis === 'TO BB' || basis === 'TBB') next.gst_through = 'CONSIGNOR';
        else if (basis === 'PAID' || basis === 'BTC') next.gst_through = 'BTC';
      }
      return next;
    });
  };

  const handleRouteBlur = (e) => {
    const { name } = e.target;
    const isFrom = name === 'from_name' || name === 'from_code';
    const code = isFrom ? form.from_code : form.to_code;
    const city = isFrom ? form.from_name : form.to_name;
    saveRouteCityCode(code, city);
  };

  const pickParty = (party, type) => {
    setForm(p => {
      const nameField = type === 'consignor' ? 'consignor_name' : 'consignee_name';
      const next = type === 'consignor'
        ? { ...p, consignor_name: party.name, consignor_address: party.address, consignor_gst: party.gst, consignor_code: party.code }
        : { ...p, consignee_name: party.name, consignee_address: party.address, consignee_gst: party.gst, consignee_code: party.code };
      if (billedPartyFieldForBasis(p.basis_of_booking) === nameField) next.billed_at = party.name;
      return next;
    });
    setShowConsignorList(false); setShowConsigneeList(false);
  };

  const calcTotal = (f = form) => {
    const n = v => parseFloat(v || 0) || 0;
    return (n(f.freight) + n(f.aoc_amount) + n(f.eov_charges) + n(f.cover_charges) + n(f.material_mgmt_ch) + n(f.collection_charges) + n(f.door_dly_charges) + n(f.pass_cc_charges) + n(f.enroute_charges) + n(f.statistical_charges) + n(f.misc_charges)).toFixed(2);
  };
  const total = useMemo(() => calcTotal(form), [form]);

  const handleCalcCFT = () => {
    const l = parseFloat(form.length || 0) || 0, w = parseFloat(form.width || 0) || 0, h = parseFloat(form.height || 0) || 0, pkgs = parseFloat(form.no_of_pkgs_dimension || form.no_of_packages || 0) || 0;
    if (l && w && h) { const cft = ((l * w * h * (pkgs || 1)) / 1728).toFixed(2); setForm(p => ({ ...p, total_cft: cft })); }
  };

  const goBack = () => navigate(`/branch/${slugFromUrl}/dashboard`);
  const goConsignments = () => navigate(`/branch/${slugFromUrl}/consignments`);
  const goPrint = (printId) => {
    const slug = getBranchById(isAdminUrl ? form.branch_id : urlBranch.id).slug;
    navigate(`/branch/${slug}/bilty-print/${printId || form.lr_no}`);
  };

  // ✅ FINAL FIX 2 - Branch wala Local me hi Save karega, Server ko chhuega hi nahi
  const handleSubmit = async (e, goPrintFlag = false) => {
    e.preventDefault();
    if (!form.lr_no) return setError('LR No. bharo');
    if (!form.consignor_name) return setError('Consignor Name bharo');
    if (!form.consignee_name) return setError('Consignee Name bharo');
    setSaving(true); setError(''); setMsg('');
    try {
      const c1 = savePartyIfNew({ name: form.consignor_name, address: form.consignor_address, gst: form.consignor_gst });
      const c2 = savePartyIfNew({ name: form.consignee_name, address: form.consignee_address, gst: form.consignee_gst });
      setParties(getParties());
      const finalForm = {
        ...form,
        branch_id: isAdminUrl ? form.branch_id : urlBranch.id,
        consignor_code: form.consignor_code || c1?.code || '', consignee_code: form.consignee_code || c2?.code || '',
        grand_total: total,
        declared_value: form.invoice_value || form.declared_value, invoice_value: form.invoice_value || form.declared_value,
        package_type: form.method_of_packing, material_desc: form.description,
        act_wt: form.actual_weight, chg_wt: form.charged_weight, freight_rate: form.rate,
        total_cft_cmt: form.total_cft, aoc_percent: form.aoc_amount, material_charges: form.material_mgmt_ch,
        with_pass_charges: form.pass_cc_charges,
        mrData: form.includeMR ? { party_name: form.mr_party_name, amount: form.mr_amount, payment_mode: form.mr_payment_mode, remarks: form.mr_remarks } : null,
        rv_no: form.includeMR ? (form.rv_no || 'MR') : form.rv_no, rv_am: form.includeMR ? form.mr_amount : form.rv_am,
      };

      // 1. LOCAL ME PAKKA SAVE - Sabke liye
      try {
        const drafts = JSON.parse(localStorage.getItem('bilty_drafts') || '[]');
        const safeForm = { ...finalForm, id: finalForm.lr_no, localDraftId: finalForm.lr_no };
        if (isEdit) {
          const idx = drafts.findIndex(d => String(d.localDraftId || d.lr_no) === String(editId));
          if (idx >= 0) drafts[idx] = { ...drafts[idx], ...safeForm };
          else drafts.push(safeForm);
        } else {
          const idx2 = drafts.findIndex(d => String(d.lr_no) === String(finalForm.lr_no));
          if (idx2 >= 0) drafts[idx2] = { ...drafts[idx2], ...safeForm };
          else drafts.push(safeForm);
        }
        localStorage.setItem('bilty_drafts', JSON.stringify(drafts));
        markLRUsed(safeForm.branch_id, form.lr_no);
      } catch {}

      // 2. SERVER SIRF ADMIN KE LIYE - Branch wala yaha aayega hi nahi, 403 aayega hi nahi
      if (isAdminUrl) {
        try {
          const token = localStorage.getItem('token');
          if (isEdit) await api.put(`/consignments/${editId}`, finalForm, { headers: { Authorization: `Bearer ${token}` } });
          else await api.post('/consignments', finalForm, { headers: { Authorization: `Bearer ${token}` } });
        } catch (err) { console.log('Admin Server fail, Local me Save hai'); }
      }

      setMsg(isEdit ? 'Bilty Update ho gayi!' : 'Bilty Save ho gayi!');
      if (goPrintFlag) goPrint(form.lr_no);
      else goConsignments();
    } catch (err) {
      setError('Save nahi hui');
    } finally { setSaving(false); }
  };

  const consignorFiltered = parties.filter(p => (form.consignor_name || '') && p.name.toLowerCase().includes((form.consignor_name || '').toLowerCase()));
  const consigneeFiltered = parties.filter(p => (form.consignee_name || '') && p.name.toLowerCase().includes((form.consignee_name || '').toLowerCase()));

  if (loadingEdit) return <div className="text-center p-10 font-bold text-xl">Bilty Load Ho Rahi Hai...</div>;

  return (
    <div className="min-h-screen bg-gray-100 p-4">
      <form onSubmit={e => handleSubmit(e, false)} className="max-w-6xl mx-auto bg-white rounded-lg shadow p-5 space-y-6">
        <div className="flex justify-between items-center flex-wrap gap-3">
          <div><h1 className="text-2xl font-bold">{isEdit ? `Edit Bilty - ${form.lr_no}` : 'New Bilty Entry'}</h1><p className="text-sm text-gray-600 font-bold">{branchName}</p></div>
          <div className="flex gap-2">
            <button type="button" onClick={goBack} className="px-4 py-2 bg-gray-600 text-white rounded font-bold">Back</button>
            <button type="button" disabled={saving} onClick={e => handleSubmit(e, true)} className="px-4 py-2 bg-green-600 text-white rounded font-bold">Save & Print</button>
            <button type="submit" disabled={saving} className="px-4 py-2 bg-blue-600 text-white rounded font-bold">{saving ? 'Saving...' : isEdit ? 'Update Bilty' : 'Save Bilty'}</button>
          </div>
        </div>
        {error && <p className="bg-red-100 text-red-700 p-3 rounded font-bold">{error}</p>}
        {msg && <p className="bg-green-100 text-green-700 p-3 rounded font-bold">{msg}</p>}
        <div className="text-right font-bold">Grand Total: Rs. {total} /-</div>

        <div className="border rounded p-4">
          <h2 className="font-bold text-lg mb-3">Branch & LR Details</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {isAdminUrl && !isEdit ? <SelectField label="Branch" name="branch_id" value={form.branch_id} onChange={handleBranchChange}>{BRANCHES.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</SelectField> : <Field label="Branch" name="branch_id" value={branchName} onChange={() => {}} readOnly={true} disabled={true} />}
            <Field label="LR No. - Edit Kar Sakte Ho" name="lr_no" value={form.lr_no} onChange={handleChange} />
            <Field label="LR Date" name="lr_date" value={form.lr_date} onChange={handleChange} type="date" />
          </div>
          <p className="text-xs mt-2 text-gray-600 font-bold">Branch: {branchName} | Agla Serial: {getNextLR(isAdminUrl ? form.branch_id : urlBranch.id, serverUsed)}</p>
        </div>

        <div className="border rounded p-4">
          <h2 className="font-bold text-lg mb-3">Route Details</h2>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <Field label="From Code" name="from_code" value={form.from_code} onChange={handleChange} onBlur={handleRouteBlur} />
            <Field label="From Name" name="from_name" value={form.from_name} onChange={handleChange} onBlur={handleRouteBlur} />
            <Field label="To Code" name="to_code" value={form.to_code} onChange={handleChange} onBlur={handleRouteBlur} />
            <Field label="To Name" name="to_name" value={form.to_name} onChange={handleChange} onBlur={handleRouteBlur} />
            <SelectField label="Delivery Type" name="delivery_type" value={form.delivery_type} onChange={handleChange}><option>DOOR DELIVERY</option><option>GODOWN DELIVERY</option><option>SELF DELIVERY</option></SelectField>
            <Field label="Issuing Office" name="issuing_office" value={form.issuing_office} onChange={handleChange} />
            <Field label="Delay Days" name="delay_days" value={form.delay_days} onChange={handleChange} type="number" />
            <SelectField label="Risk Type" name="risk_type" value={form.risk_type} onChange={handleChange}><option>OWNER RISK</option><option>CARRIER RISK</option></SelectField>
            <SelectField label="Load Type" name="load_type" value={form.load_type} onChange={handleChange}><option>FULL LOAD</option><option>PART LOAD</option></SelectField>
            <Field label="Distance (Kms)" name="distance_kms" value={form.distance_kms} onChange={handleChange} type="number" />
          </div>
        </div>

        <div className="border rounded p-4">
          <h2 className="font-bold text-lg mb-3">Consignor Details</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="relative">
              <Field label="Consignor Name *" name="consignor_name" value={form.consignor_name} onChange={(e) => { handleChange(e); setShowConsignorList(true); }} placeholder="Naam likhe" />
              {showConsignorList && consignorFiltered.length > 0 && <div className="absolute z-10 bg-white border shadow rounded w-full max-h-40 overflow-auto">{consignorFiltered.map(p => <div key={p.code} onClick={() => pickParty(p, 'consignor')} className="p-2 hover:bg-gray-100 cursor-pointer text-sm">{p.name} - {p.code}</div>)}</div>}
            </div>
            <AddressField label="Consignor Address" name="consignor_address" value={form.consignor_address} onChange={handleChange} placeholder="Pura address likhe" />
            <Field label="Consignor GST No." name="consignor_gst" value={form.consignor_gst} onChange={handleChange} />
            <Field label="Customer Code" name="consignor_code" value={form.consignor_code} onChange={handleChange} />
            <Field label="Invoice No." name="invoice_no" value={form.invoice_no} onChange={handleChange} />
            <Field label="Invoice Date" name="invoice_date" value={form.invoice_date} onChange={handleChange} type="date" />
          </div>
        </div>

        <div className="border rounded p-4">
          <h2 className="font-bold text-lg mb-3">Consignee Details</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="relative">
              <Field label="Consignee Name *" name="consignee_name" value={form.consignee_name} onChange={(e) => { handleChange(e); setShowConsigneeList(true); }} placeholder="Naam likhe" />
              {showConsigneeList && consigneeFiltered.length > 0 && <div className="absolute z-10 bg-white border shadow rounded w-full max-h-40 overflow-auto">{consigneeFiltered.map(p => <div key={p.code} onClick={() => pickParty(p, 'consignee')} className="p-2 hover:bg-gray-100 cursor-pointer text-sm">{p.name} - {p.code}</div>)}</div>}
            </div>
            <AddressField label="Consignee Address" name="consignee_address" value={form.consignee_address} onChange={handleChange} placeholder="Pura address likhe" />
            <Field label="Consignee GST No." name="consignee_gst" value={form.consignee_gst} onChange={handleChange} />
            <Field label="Customer Code" name="consignee_code" value={form.consignee_code} onChange={handleChange} />
            <Field label="PO No." name="po_no" value={form.po_no} onChange={handleChange} />
            <Field label="PO Date" name="po_date" value={form.po_date} onChange={handleChange} type="date" />
          </div>
        </div>

        <div className="border rounded p-4">
          <h2 className="font-bold text-lg mb-3">Lorry & Delivery Details</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Field label="Lorry No." name="lorry_no" value={form.lorry_no} onChange={handleChange} />
            <Field label="Driver Mobile No." name="driver_mobile" value={form.driver_mobile} onChange={handleChange} />
            <Field label="Unloading Party Mobile No." name="unloading_party_mobile" value={form.unloading_party_mobile} onChange={handleChange} />
            <AddressField label="Delivery Godown Address" name="delivery_godown_address" value={form.delivery_godown_address} onChange={handleChange} />
            <AddressField label="Pickup Address" name="pickup_address" value={form.pickup_address} onChange={handleChange} />
          </div>
        </div>

        <div className="border rounded p-4">
          <h2 className="font-bold text-lg mb-3">Goods Details</h2>
          <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
            <Field label="No. of Packages" name="no_of_packages" value={form.no_of_packages} onChange={handleChange} type="number" />
            <Field label="Method of Packing" name="method_of_packing" value={form.method_of_packing} onChange={handleChange} />
            <Field label="HSN Code" name="hsn_code" value={form.hsn_code} onChange={handleChange} />
            <Field label="Actual Weight (Kgs)" name="actual_weight" value={form.actual_weight} onChange={handleChange} type="number" />
            <Field label="Charged Weight (Kgs)" name="charged_weight" value={form.charged_weight} onChange={handleChange} type="number" />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mt-4">
            <div className="md:col-span-4"><AddressField label="Description (Said to Contain)" name="description" value={form.description} onChange={handleChange} placeholder="Maal ka naam likhe" /></div>
            <Field label="Length" name="length" value={form.length} onChange={handleChange} type="number" />
            <Field label="Width" name="width" value={form.width} onChange={handleChange} type="number" />
            <Field label="Height" name="height" value={form.height} onChange={handleChange} type="number" />
            <Field label="No. of Pkgs (Dimension)" name="no_of_pkgs_dimension" value={form.no_of_pkgs_dimension} onChange={handleChange} type="number" />
            <Field label="Total CFT / CMT" name="total_cft" value={form.total_cft} onChange={handleChange} type="number" />
            <Field label="Rate" name="rate" value={form.rate} onChange={handleChange} type="number" />
            <Field label="Private Marks" name="private_marks" value={form.private_marks} onChange={handleChange} />
            <Field label="E-Way Bill No." name="eway_bill_no" value={form.eway_bill_no} onChange={handleChange} />
            <Field label="E-Way Valid Upto" name="eway_valid_upto" value={form.eway_valid_upto} onChange={handleChange} type="date" />
          </div>
          <button type="button" onClick={handleCalcCFT} className="mt-3 px-3 py-2 bg-gray-200 rounded font-bold text-sm">CFT Calculate Kare</button>
        </div>

        <div className="border rounded p-4">
          <h2 className="font-bold text-lg mb-3">Insurance Details</h2>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <Field label="Insurance Company" name="insurance_company" value={form.insurance_company} onChange={handleChange} />
            <Field label="Policy No." name="policy_no" value={form.policy_no} onChange={handleChange} />
            <Field label="Insurance Date" name="insurance_date" value={form.insurance_date} onChange={handleChange} type="date" />
            <Field label="Insurance Amount (Rs.)" name="insurance_amount" value={form.insurance_amount} onChange={handleChange} type="number" />
          </div>
        </div>

        <div className="border rounded p-4">
          <h2 className="font-bold text-lg mb-3">Booking & Payment Details</h2>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <SelectField label="Basis of Booking" name="basis_of_booking" value={form.basis_of_booking} onChange={handleChange}><option value="TO_PAY">(1) To Pay</option><option value="TO_BE_BILLED">(2) To Be Billed</option><option value="PAID">(3) Paid</option></SelectField>
            <Field label="Invoice Value (Rs.)" name="invoice_value" value={invoiceFocused ? (form.invoice_value || form.declared_value) : formatIndianAmount(form.invoice_value || form.declared_value)} onChange={handleChange} onFocus={() => setInvoiceFocused(true)} onBlur={() => setInvoiceFocused(false)} type="text" inputMode="decimal" />
            <Field label="Billed At With M/s" name="billed_at" value={form.billed_at} onChange={handleChange} />
            <SelectField label="GST Through" name="gst_through" value={form.gst_through} onChange={handleChange}><option>CONSIGNOR</option><option>CONSIGNEE</option><option>BTC</option></SelectField>
          </div>
        </div>

        <div className="border rounded p-4 bg-yellow-50">
          <h2 className="font-bold text-lg mb-3">Money Receipt (MR) Details</h2>
          <label className="flex items-center gap-2 font-bold text-sm mb-3"><input type="checkbox" name="includeMR" checked={form.includeMR} onChange={handleChange} /> MR Include Kare</label>
          {form.includeMR && (
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <Field label="MR Party Name" name="mr_party_name" value={form.mr_party_name} onChange={handleChange} />
              <Field label="MR Amount (Rs.)" name="mr_amount" value={form.mr_amount} onChange={handleChange} type="number" />
              <SelectField label="Payment Mode" name="mr_payment_mode" value={form.mr_payment_mode} onChange={handleChange}><option>Cash</option><option>UPI</option><option>Bank Transfer</option><option>Cheque</option></SelectField>
              <Field label="Remarks" name="mr_remarks" value={form.mr_remarks} onChange={handleChange} />
            </div>
          )}
        </div>

        <div className="border rounded p-4">
          <h2 className="font-bold text-lg mb-3">Charges Details</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Field label="Freight" name="freight" value={form.freight} onChange={handleChange} type="number" />
            <Field label="A.O.C." name="aoc_amount" value={form.aoc_amount} onChange={handleChange} type="number" />
            <Field label="EOV Charges" name="eov_charges" value={form.eov_charges} onChange={handleChange} type="number" />
            <Field label="Cover Charges" name="cover_charges" value={form.cover_charges} onChange={handleChange} type="number" />
            <Field label="Material Mgmt Charges" name="material_mgmt_ch" value={form.material_mgmt_ch} onChange={handleChange} type="number" />
            <Field label="Collection Charges" name="collection_charges" value={form.collection_charges} onChange={handleChange} type="number" />
            <Field label="Door Delivery Charges" name="door_dly_charges" value={form.door_dly_charges} onChange={handleChange} type="number" />
            <Field label="With Pass / CC Charges" name="pass_cc_charges" value={form.pass_cc_charges} onChange={handleChange} type="number" />
            <Field label="Enroute Charges" name="enroute_charges" value={form.enroute_charges} onChange={handleChange} type="number" />
            <Field label="Statistical Charges" name="statistical_charges" value={form.statistical_charges} onChange={handleChange} type="number" />
            <Field label="Misc. Charges" name="misc_charges" value={form.misc_charges} onChange={handleChange} type="number" />
          </div>
          <div className="mt-4 text-right font-black text-xl">GRAND TOTAL: Rs. {total}</div>
        </div>

        <div className="flex gap-2 justify-end">
          <button type="button" onClick={goBack} className="px-4 py-2 bg-gray-600 text-white rounded font-bold">Back</button>
          <button type="button" disabled={saving} onClick={e => handleSubmit(e, true)} className="px-4 py-2 bg-green-600 text-white rounded font-bold">Save & Print</button>
          <button type="submit" disabled={saving} className="px-4 py-2 bg-blue-600 text-white rounded font-bold">{saving ? 'Saving...' : isEdit ? 'Update Bilty' : 'Save Bilty'}</button>
        </div>
      </form>
    </div>
  );
};

export default BiltyEntry;
