import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import api from '../api';

// ============ BRANCH WISE SERIAL - FINAL - KABHI MIX NAHI HOGA ============
const BRANCHES = [
  { id: 'ADMIN', name: 'Admin - Rajgarh (Head Office)', prefix: 'BTC-', start: 12316, lastKnown: 12315 },
  { id: 'AHMEDABAD', name: 'Ahmedabad Branch', prefix: 'BTC-', start: 13085, lastKnown: 13084 },
  { id: 'DELHI', name: 'Delhi Branch', prefix: 'BTC-', start: 14001, lastKnown: 14000 },
  { id: 'WAGHOLI', name: 'Wagholi Branch', prefix: 'BTC-', start: 15001, lastKnown: 15000 },
];

// Party Master - localStorage me save hoga, Party Code ke sath
const getParties = () => { try { return JSON.parse(localStorage.getItem('btc_parties') || '[]'); } catch { return []; } };
const savePartyIfNew = (p) => {
  if (!p.name) return null;
  const list = getParties();
  const found = list.find(x => (x.name || '').toLowerCase().trim() === p.name.toLowerCase().trim() && (x.gst || '') === (p.gst || ''));
  if (found) return found;
  const code = `BTC-P-${String(list.length + 1).padStart(3, '0')}`;
  const np = { code, name: p.name, address: p.address || '', gst: p.gst || '', type: p.type || 'BOTH' };
  list.push(np); localStorage.setItem('btc_parties', JSON.stringify(list));
  return np;
};

// Branch ka agla LR nikalna - local + server dono se max leke
const getNextLR = (branchId) => {
  const b = BRANCHES.find(x => x.id === branchId) || BRANCHES[0];
  let max = b.lastKnown;
  try {
    const all = JSON.parse(localStorage.getItem('btc_last_lr') || '{}');
    if (all[branchId]) max = Math.max(max, all[branchId]);
    const drafts = JSON.parse(localStorage.getItem('bilty_drafts') || '[]');
    drafts.filter(d => d.branch_id === branchId).forEach(d => {
      const n = parseInt(String(d.lr_no || '').replace(/\D/g, '') || '0', 10);
      if (n > max) max = n;
    });
  } catch {}
  return `${b.prefix}${max + 1}`;
};
const setLastLR = (branchId, lrNo) => {
  const n = parseInt(String(lrNo || '').replace(/\D/g, '') || '0', 10);
  const all = JSON.parse(localStorage.getItem('btc_last_lr') || '{}');
  all[branchId] = Math.max(all[branchId] || 0, n);
  localStorage.setItem('btc_last_lr', JSON.stringify(all));
};

const emptyForm = {
  branch_id: 'ADMIN', lr_no: '', lr_date: new Date().toISOString().slice(0, 10),
  from_code: '', from_name: '', to_code: '', to_name: '', delivery_type: 'DOOR DELIVERY',
  unloading_party_mobile: '', delivery_godown_address: '', lorry_no: '', vehicle_no: '', driver_mobile: '', pickup_address: '',
  consignor_name: '', consignor_address: '', consignor_gst: '', consignor_code: '', invoice_no: '', invoice_date: '',
  consignee_name: '', consignee_address: '', consignee_gst: '', consignee_code: '', po_no: '', po_date: '',
  no_of_packages: '', method_of_packing: '', package_type: '', hsn_code: '', description: '', material_desc: '',
  length: '', width: '', height: '', no_of_pkgs_dimension: '', total_cft: '', total_cft_cmt: '',
  eway_bill_no: '', eway_valid_upto: '', actual_weight: '', act_wt: '', charged_weight: '', chg_wt: '', rate: '', freight_rate: '',
  distance_kms: '', distance: '', private_marks: '', load_type: 'FULL LOAD', risk_type: 'OWNER RISK', delay_days: '',
  issuing_office: '', branch_address: '', insurance_company: '', policy_no: '', insurance_policy_no: '', insurance_date: '', insurance_amount: '',
  freight: '', aoc_amount: '', aoc_percent: '', eov_charges: '', cover_charges: '', material_mgmt_ch: '', material_charges: '',
  collection_charges: '', door_dly_charges: '', pass_cc_charges: '', with_pass_charges: '', enroute_charges: '', statistical_charges: '', misc_charges: '',
  grand_total: '', declared_value: '', basis_of_booking: 'TO_PAY', billed_at: '', basis_party: '', gst_through: 'CONSIGNOR',
};

const BiltyEntry = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const isEdit = id && id !== 'new';
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [parties, setParties] = useState(getParties());
  const [showConsignorList, setShowConsignorList] = useState(false);
  const [showConsigneeList, setShowConsigneeList] = useState(false);

  // Branch badalte hi Auto LR
  useEffect(() => {
    if (isEdit) return;
    setForm(p => ({ ...p, lr_no: getNextLR(p.branch_id) }));
  }, [form.branch_id, isEdit]);

  // New entry kholte hi Admin ka agla LR
  useEffect(() => {
    if (!isEdit) setForm(p => ({ ...p, branch_id: p.branch_id || 'ADMIN', lr_no: getNextLR(p.branch_id || 'ADMIN') }));
    else {
      api.get(`/consignments/${id}`).then(r => { const d = r.data?.data || r.data || {}; setForm(prev => ({ ...prev, ...d })); }).catch(() => {});
    }
    // eslint-disable-next-line
  }, [id]);

  const handleChange = (e) => { const { name, value } = e.target; setForm(p => ({ ...p, [name]: value })); };

  // Party select karte hi sab apne aap
  const pickParty = (party, type) => {
    if (type === 'consignor') setForm(p => ({ ...p, consignor_name: party.name, consignor_address: party.address, consignor_gst: party.gst, consignor_code: party.code }));
    else setForm(p => ({ ...p, consignee_name: party.name, consignee_address: party.address, consignee_gst: party.gst, consignee_code: party.code }));
    setShowConsignorList(false); setShowConsigneeList(false);
  };

  const calcTotal = (f = form) => {
    const n = v => parseFloat(v || 0) || 0;
    return (n(f.freight) + n(f.aoc_amount || f.aoc_percent) + n(f.eov_charges) + n(f.cover_charges) + n(f.material_mgmt_ch || f.material_charges) + n(f.collection_charges) + n(f.door_dly_charges) + n(f.pass_cc_charges || f.with_pass_charges) + n(f.enroute_charges) + n(f.statistical_charges) + n(f.misc_charges)).toFixed(2);
  };
  const total = useMemo(() => calcTotal(form), [form]);

  const handleCalcCFT = () => {
    const l = parseFloat(form.length || 0) || 0, w = parseFloat(form.width || 0) || 0, h = parseFloat(form.height || 0) || 0, pkgs = parseFloat(form.no_of_pkgs_dimension || form.no_of_packages || 0) || 0;
    if (l && w && h) { const cft = ((l * w * h * (pkgs || 1)) / 1728).toFixed(2); setForm(p => ({ ...p, total_cft: cft, total_cft_cmt: cft })); }
  };

  const handleSubmit = async (e, goPrint = false) => {
    e.preventDefault();
    if (!form.lr_no) return setError('LR No. nahi aaya, Branch dobara select karo');
    if (!form.consignor_name) return setError('Consignor Name bharo');
    if (!form.consignee_name) return setError('Consignee Name bharo');
    setSaving(true); setError(''); setMsg('');
    try {
      // 1. Party Auto-Save - Party Code ke sath
      const c1 = savePartyIfNew({ name: form.consignor_name, address: form.consignor_address, gst: form.consignor_gst, type: 'CONSIGNOR' });
      const c2 = savePartyIfNew({ name: form.consignee_name, address: form.consignee_address, gst: form.consignee_gst, type: 'CONSIGNEE' });
      setParties(getParties());
      const finalForm = {
        ...form,
        branch_id: form.branch_id, // isi se data alag rahega, mix nahi hoga
        consignor_code: form.consignor_code || c1?.code || '', consignee_code: form.consignee_code || c2?.code || '',
        method_of_packing: form.method_of_packing || form.package_type, package_type: form.method_of_packing || form.package_type,
        description: form.description || form.material_desc, material_desc: form.description || form.material_desc,
        actual_weight: form.actual_weight || form.act_wt, charged_weight: form.charged_weight || form.chg_wt,
        rate: form.rate || form.freight_rate, grand_total: total, total_cft: form.total_cft || form.total_cft_cmt,
        aoc_amount: form.aoc_amount || form.aoc_percent, material_mgmt_ch: form.material_mgmt_ch || form.material_charges,
        pass_cc_charges: form.pass_cc_charges || form.with_pass_charges, lorry_no: form.lorry_no || form.vehicle_no, vehicle_no: form.lorry_no || form.vehicle_no,
      };
      const token = localStorage.getItem('token');
      let savedId = id;
      if (isEdit) await api.put(`/consignments/${id}`, finalForm, { headers: { Authorization: `Bearer ${token}` } });
      else { const res = await api.post('/consignments', finalForm, { headers: { Authorization: `Bearer ${token}` } }); savedId = res.data?.data?.id || res.data?.id || finalForm.lr_no; }
      // 2. Serial aage badhao
      setLastLR(finalForm.branch_id, finalForm.lr_no);
      setMsg(`Bilty Save ho gayi! Party Code: ${c1?.code || ''} / ${c2?.code || ''} - Agli Bilty: ${getNextLR(finalForm.branch_id)}`);
      if (goPrint) navigate(`/bilty-print/${savedId}`);
      else navigate('/consignments');
    } catch (err) {
      // Offline ho to bhi serial + party save
      try {
        savePartyIfNew({ name: form.consignor_name, address: form.consignor_address, gst: form.consignor_gst });
        savePartyIfNew({ name: form.consignee_name, address: form.consignee_address, gst: form.consignee_gst });
        const drafts = JSON.parse(localStorage.getItem('bilty_drafts') || '[]');
        drafts.push({ ...form, localDraftId: form.lr_no, grand_total: total });
        localStorage.setItem('bilty_drafts', JSON.stringify(drafts));
        setLastLR(form.branch_id, form.lr_no);
        if (goPrint) navigate(`/bilty-print/${form.lr_no}`); else navigate('/consignments');
      } catch { setError(err.response?.data?.error || 'Save nahi hui'); }
    } finally { setSaving(false); }
  };

  const Input = ({ label, name, type = 'text' }) => (
    <label className="flex flex-col gap-1 text-sm font-bold"><span>{label}</span><input type={type} name={name} value={form[name] || ''} onChange={handleChange} className="border border-gray-300 p-2 rounded font-normal" /></label>
  );
  const Select = ({ label, name, children }) => (
    <label className="flex flex-col gap-1 text-sm font-bold"><span>{label}</span><select name={name} value={form[name] || ''} onChange={handleChange} className="border border-gray-300 p-2 rounded font-normal">{children}</select></label>
  );

  const consignorFiltered = parties.filter(p => p.name.toLowerCase().includes((form.consignor_name || '').toLowerCase()));
  const consigneeFiltered = parties.filter(p => p.name.toLowerCase().includes((form.consignee_name || '').toLowerCase()));

  return (
    <div className="min-h-screen bg-gray-100 p-4">
      <form onSubmit={e => handleSubmit(e, false)} className="max-w-6xl mx-auto bg-white rounded-lg shadow p-5 space-y-6">
        <div className="flex justify-between items-center flex-wrap gap-3">
          <h1 className="text-2xl font-bold">{isEdit ? 'Edit Bilty' : 'New Bilty Entry'}</h1>
          <div className="flex gap-2">
            <button type="button" onClick={() => navigate('/consignments')} className="px-4 py-2 bg-gray-600 text-white rounded font-bold">Back</button>
            <button type="button" disabled={saving} onClick={e => handleSubmit(e, true)} className="px-4 py-2 bg-green-600 text-white rounded font-bold">Save & Print</button>
            <button type="submit" disabled={saving} className="px-4 py-2 bg-blue-600 text-white rounded font-bold">{saving ? 'Saving...' : 'Save Bilty'}</button>
          </div>
        </div>
        {error && <p className="bg-red-100 text-red-700 p-3 rounded font-bold">{error}</p>}
        {msg && <p className="bg-green-100 text-green-700 p-3 rounded font-bold">{msg}</p>}
        <div className="text-right font-bold">Grand Total: Rs. {total} /- | Agli Bilty isi Branch ki: {getNextLR(form.branch_id)}</div>

        <div className="border-2 border-blue-400 rounded p-4 bg-blue-50">
          <h2 className="font-bold text-lg mb-3">Branch & LR - Auto Serial (Haath se mat badalna)</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Select label="Branch Select Karo *" name="branch_id">{BRANCHES.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
            <Input label="LR No. - Auto Aayega *" name="lr_no" />
            <Input label="LR Date" name="lr_date" type="date" />
          </div>
          <p className="text-xs mt-2 font-bold text-blue-800">Admin = BTC-12316 se, Ahmedabad = BTC-13085 se, Delhi = BTC-14001 se, Wagholi = BTC-15001 se. Branch badalte hi number apne aap badal jayega.</p>
        </div>

        <div className="border rounded p-4">
          <h2 className="font-bold text-lg mb-3">LR & Route - Photo wali Bilty wala</h2>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <Input label="From Code" name="from_code" /><Input label="From Name" name="from_name" /><Input label="To Code" name="to_code" /><Input label="To Name" name="to_name" />
            <Select label="Delivery Type" name="delivery_type"><option>DOOR DELIVERY</option><option>GODOWN DELIVERY</option><option>SELF DELIVERY</option></Select>
            <Input label="Issuing Office" name="issuing_office" /><Input label="Delay Days" name="delay_days" type="number" />
            <Select label="Risk Type" name="risk_type"><option>OWNER RISK</option><option>CARRIER RISK</option></Select>
            <Select label="Load Type" name="load_type"><option>FULL LOAD</option><option>PART LOAD</option></Select>
            <Input label="Distance Kms" name="distance_kms" type="number" />
          </div>
        </div>

        <div className="border rounded p-4 relative">
          <h2 className="font-bold text-lg mb-3">Consignor - Naam likhte hi Party apne aap</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <label className="flex flex-col gap-1 text-sm font-bold"><span>Consignor Name *</span><input name="consignor_name" value={form.consignor_name || ''} onChange={handleChange} onFocus={() => setShowConsignorList(true)} className="border border-gray-300 p-2 rounded font-normal" placeholder="Naam likho, purani party apne aap aayegi" />
              {showConsignorList && consignorFiltered.length > 0 && <div className="bg-white border shadow rounded max-h-40 overflow-auto">{consignorFiltered.map(p => <div key={p.code} onClick={() => pickParty(p, 'consignor')} className="p-2 hover:bg-gray-100 cursor-pointer text-sm">{p.name} - {p.code} - {p.gst}</div>)}</div>}
            </label>
            <Input label="Consignor Address" name="consignor_address" /><Input label="Consignor GST" name="consignor_gst" />
            <Input label="Customer Code (Auto)" name="consignor_code" /><Input label="Invoice No." name="invoice_no" /><Input label="Invoice Date" name="invoice_date" type="date" />
          </div>
        </div>

        <div className="border rounded p-4 relative">
          <h2 className="font-bold text-lg mb-3">Consignee / Bank</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <label className="flex flex-col gap-1 text-sm font-bold"><span>Consignee Name *</span><input name="consignee_name" value={form.consignee_name || ''} onChange={handleChange} onFocus={() => setShowConsigneeList(true)} className="border border-gray-300 p-2 rounded font-normal" placeholder="Naam likho, purani party apne aap aayegi" />
              {showConsigneeList && consigneeFiltered.length > 0 && <div className="bg-white border shadow rounded max-h-40 overflow-auto">{consigneeFiltered.map(p => <div key={p.code} onClick={() => pickParty(p, 'consignee')} className="p-2 hover:bg-gray-100 cursor-pointer text-sm">{p.name} - {p.code} - {p.gst}</div>)}</div>}
            </label>
            <Input label="Consignee Address" name="consignee_address" /><Input label="Consignee GST" name="consignee_gst" />
            <Input label="Customer Code (Auto)" name="consignee_code" /><Input label="PO No." name="po_no" /><Input label="PO Date" name="po_date" type="date" />
          </div>
        </div>

        <div className="border rounded p-4">
          <h2 className="font-bold text-lg mb-3">Lorry / Delivery</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Input label="Lorry No." name="lorry_no" /><Input label="Driver Mobile" name="driver_mobile" /><Input label="Unloading Party Mobile" name="unloading_party_mobile" />
            <Input label="Delivery Godown Address" name="delivery_godown_address" /><Input label="Pickup Address" name="pickup_address" />
          </div>
        </div>

        <div className="border rounded p-4">
          <h2 className="font-bold text-lg mb-3">Goods Details - Print me yahi dikhega</h2>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <Input label="No. of Packages" name="no_of_packages" type="number" /><Input label="Method of Packing" name="method_of_packing" /><Input label="HSN Code" name="hsn_code" /><Input label="Description" name="description" />
            <Input label="Length" name="length" type="number" /><Input label="Width" name="width" type="number" /><Input label="Height" name="height" type="number" /><Input label="No. of Pkgs (Dimension)" name="no_of_pkgs_dimension" type="number" />
            <Input label="Total CFT / CMT" name="total_cft" type="number" /><Input label="Actual Wt. (Kgs)" name="actual_weight" type="number" /><Input label="Charged Wt. (Kgs)" name="charged_weight" type="number" /><Input label="Rate / Fixed" name="rate" type="number" />
            <Input label="Private Marks" name="private_marks" /><Input label="E-Way Bill No." name="eway_bill_no" /><Input label="E-Way Valid Upto" name="eway_valid_upto" type="date" /><Input label="Declared Value" name="declared_value" type="number" />
          </div>
          <button type="button" onClick={handleCalcCFT} className="mt-3 px-3 py-2 bg-gray-200 rounded font-bold text-sm">CFT Calculate Karo</button>
        </div>

        <div className="border rounded p-4">
          <h2 className="font-bold text-lg mb-3">Insurance</h2>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <Input label="Insurance Company" name="insurance_company" /><Input label="Policy No." name="policy_no" /><Input label="Insurance Date" name="insurance_date" type="date" /><Input label="Insurance Amount" name="insurance_amount" type="number" />
          </div>
        </div>

        <div className="border rounded p-4">
          <h2 className="font-bold text-lg mb-3">Booking / Payment</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Select label="Basis of Booking" name="basis_of_booking"><option value="TO_PAY">(1) To Pay</option><option value="TO_BE_BILLED">(2) To Be Billed</option><option value="PAID">(3) Paid</option></Select>
            <Input label="Billed At With M/s" name="billed_at" />
            <Select label="GST Through" name="gst_through"><option>CONSIGNOR</option><option>CONSIGNEE</option><option>NBT.C</option></Select>
          </div>
        </div>

        <div className="border rounded p-4">
          <h2 className="font-bold text-lg mb-3">Charges - Print wale sab</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Input label="FREIGHT" name="freight" type="number" /><Input label="A.O.C. % / Amount" name="aoc_amount" type="number" /><Input label="EOV CHARGES" name="eov_charges" type="number" />
            <Input label="COVER CHARGES" name="cover_charges" type="number" /><Input label="MATERIAL MGMT CH" name="material_mgmt_ch" type="number" /><Input label="COLLECTION CHARGES" name="collection_charges" type="number" />
            <Input label="DOOR DLY CHARGES" name="door_dly_charges" type="number" /><Input label="WITH PASS / CC CHARGES" name="pass_cc_charges" type="number" /><Input label="ENROUTE CHARGES" name="enroute_charges" type="number" />
            <Input label="STATISTICAL CHARGES" name="statistical_charges" type="number" /><Input label="MISC. CHARGES" name="misc_charges" type="number" />
          </div>
          <div className="mt-4 text-right font-black text-xl">GRAND TOTAL: Rs. {total}</div>
        </div>

        <div className="flex gap-2 justify-end">
          <button type="button" onClick={() => navigate('/consignments')} className="px-4 py-2 bg-gray-600 text-white rounded font-bold">Back</button>
          <button type="button" disabled={saving} onClick={e => handleSubmit(e, true)} className="px-4 py-2 bg-green-600 text-white rounded font-bold">Save & Print</button>
          <button type="submit" disabled={saving} className="px-4 py-2 bg-blue-600 text-white rounded font-bold">{saving ? 'Saving...' : 'Save Bilty'}</button>
        </div>
      </form>
    </div>
  );
};

export default BiltyEntry;
