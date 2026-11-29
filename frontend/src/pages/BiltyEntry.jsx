import React, { useState, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import api from '../api';

const API_URL = import.meta.env.VITE_API_URL || '/api';

const emptyForm = {
  lr_no: '',
  lr_date: new Date().toISOString().slice(0, 10),
  from_code: '',
  from_name: '',
  to_code: '',
  to_name: '',
  delivery_type: 'DOOR DELIVERY',
  unloading_party_mobile: '',
  delivery_godown_address: '',
  lorry_no: '',
  vehicle_no: '',
  driver_mobile: '',
  pickup_address: '',
  consignor_name: '',
  consignor_address: '',
  consignor_gst: '',
  consignor_code: '',
  invoice_no: '',
  invoice_date: '',
  consignee_name: '',
  consignee_address: '',
  consignee_gst: '',
  consignee_code: '',
  po_no: '',
  po_date: '',
  no_of_packages: '',
  method_of_packing: '',
  package_type: '',
  hsn_code: '',
  description: '',
  material_desc: '',
  length: '',
  width: '',
  height: '',
  no_of_pkgs_dimension: '',
  total_cft: '',
  total_cft_cmt: '',
  eway_bill_no: '',
  eway_valid_upto: '',
  actual_weight: '',
  act_wt: '',
  charged_weight: '',
  chg_wt: '',
  rate: '',
  freight_rate: '',
  distance_kms: '',
  distance: '',
  private_marks: '',
  load_type: 'FULL LOAD',
  risk_type: 'OWNER RISK',
  delay_days: '',
  issuing_office: '',
  branch_address: '',
  insurance_company: '',
  policy_no: '',
  insurance_policy_no: '',
  insurance_date: '',
  insurance_amount: '',
  freight: '',
  aoc_amount: '',
  aoc_percent: '',
  eov_charges: '',
  cover_charges: '',
  material_mgmt_ch: '',
  material_charges: '',
  collection_charges: '',
  door_dly_charges: '',
  pass_cc_charges: '',
  with_pass_charges: '',
  enroute_charges: '',
  statistical_charges: '',
  misc_charges: '',
  grand_total: '',
  declared_value: '',
  basis_of_booking: 'TO_PAY',
  billed_at: '',
  basis_party: '',
  gst_through: 'CONSIGNOR',
  customer_code_consignor: '',
  customer_code_consignee: '',
  unloading_mobile: '',
  godown_address: '',
};

const BiltyEntry = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const isEdit = id && id !== 'new';
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');

  useEffect(() => {
    if (!isEdit) return;
    const load = async () => {
      try {
        const token = localStorage.getItem('token');
        const res = await api.get(`/consignments/${id}`, { headers: { Authorization: `Bearer ${token}` } });
        const d = res.data?.data || res.data || {};
        setForm((p) => ({ ...p, ...d }));
      } catch (e) { setError('Data load nahi hua'); }
    };
    load();
  }, [id, isEdit]);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setForm((p) => ({ ...p, [name]: value }));
  };

  // Print wala hi total formula - same
  const calcTotal = (f = form) => {
    const n = (v) => parseFloat(v || 0) || 0;
    const sum = n(f.freight) + n(f.aoc_amount || f.aoc_percent) + n(f.eov_charges) + n(f.cover_charges) + n(f.material_mgmt_ch || f.material_charges) + n(f.collection_charges) + n(f.door_dly_charges) + n(f.pass_cc_charges || f.with_pass_charges) + n(f.enroute_charges) + n(f.statistical_charges) + n(f.misc_charges);
    return sum.toFixed(2);
  };

  const total = calcTotal();

  // CFT auto - L x W x H x Pkgs / 1728 (agar khali hai to)
  const handleCalcCFT = () => {
    const l = parseFloat(form.length || 0) || 0;
    const w = parseFloat(form.width || 0) || 0;
    const h = parseFloat(form.height || 0) || 0;
    const pkgs = parseFloat(form.no_of_pkgs_dimension || form.no_of_packages || 0) || 0;
    if (l && w && h) {
      const cft = ((l * w * h * (pkgs || 1)) / 1728).toFixed(2);
      setForm((p) => ({ ...p, total_cft: cft, total_cft_cmt: cft }));
    }
  };

  const handleSubmit = async (e, goPrint = false) => {
    e.preventDefault();
    if (!form.lr_no) return setError('LR No. bharna jaruri hai');
    if (!form.consignor_name) return setError('Consignor Name bharna jaruri hai');
    if (!form.consignee_name) return setError('Consignee Name bharna jaruri hai');
    setSaving(true); setError(''); setMsg('');
    try {
      const payload = {
        ...form,
        method_of_packing: form.method_of_packing || form.package_type,
        package_type: form.method_of_packing || form.package_type,
        description: form.description || form.material_desc,
        material_desc: form.description || form.material_desc,
        actual_weight: form.actual_weight || form.act_wt,
        charged_weight: form.charged_weight || form.chg_wt,
        rate: form.rate || form.freight_rate,
        grand_total: total,
        total_cft: form.total_cft || form.total_cft_cmt,
        aoc_amount: form.aoc_amount || form.aoc_percent,
        material_mgmt_ch: form.material_mgmt_ch || form.material_charges,
        pass_cc_charges: form.pass_cc_charges || form.with_pass_charges,
        lorry_no: form.lorry_no || form.vehicle_no,
        vehicle_no: form.lorry_no || form.vehicle_no,
      };
      const token = localStorage.getItem('token');
      let savedId = id;
      if (isEdit) {
        await api.put(`/consignments/${id}`, payload, { headers: { Authorization: `Bearer ${token}` } });
      } else {
        const res = await api.post('/consignments', payload, { headers: { Authorization: `Bearer ${token}` } });
        savedId = res.data?.data?.id || res.data?.id || res.data?.data?.lr_no || form.lr_no;
      }
      setMsg('Bilty Save ho gayi!');
      if (goPrint) navigate(`/bilty-print/${savedId}`);
      else navigate('/consignments');
    } catch (err) {
      // Offline ho to draft save kar lo, Print phir bhi khulega
      try {
        const drafts = JSON.parse(localStorage.getItem('bilty_drafts') || '[]');
        drafts.push({ ...form, localDraftId: form.lr_no || Date.now().toString(), grand_total: total });
        localStorage.setItem('bilty_drafts', JSON.stringify(drafts));
        setMsg('Net nahi tha, Draft me save ho gayi');
        if (goPrint) navigate(`/bilty-print/${form.lr_no}`);
        else navigate('/consignments');
      } catch (e2) { setError(err.response?.data?.error || 'Save nahi hui, dobara try karo'); }
    } finally { setSaving(false); }
  };

  const Input = ({ label, name, type = 'text', placeholder = '' }) => (
    <label className="flex flex-col gap-1 text-sm font-bold">
      <span>{label}</span>
      <input type={type} name={name} value={form[name] || ''} onChange={handleChange} placeholder={placeholder} className="border border-gray-300 p-2 rounded font-normal" />
    </label>
  );

  const Select = ({ label, name, children }) => (
    <label className="flex flex-col gap-1 text-sm font-bold">
      <span>{label}</span>
      <select name={name} value={form[name] || ''} onChange={handleChange} className="border border-gray-300 p-2 rounded font-normal">{children}</select>
    </label>
  );

  return (
    <div className="min-h-screen bg-gray-100 p-4">
      <form onSubmit={(e) => handleSubmit(e, false)} className="max-w-6xl mx-auto bg-white rounded-lg shadow p-5 space-y-6">
        <div className="flex justify-between items-center flex-wrap gap-3">
          <h1 className="text-2xl font-bold">{isEdit ? 'Edit Bilty' : 'New Bilty Entry'}</h1>
          <div className="flex gap-2">
            <button type="button" onClick={() => navigate('/consignments')} className="px-4 py-2 bg-gray-600 text-white rounded font-bold">Back</button>
            <button type="button" disabled={saving} onClick={(e) => handleSubmit(e, true)} className="px-4 py-2 bg-green-600 text-white rounded font-bold">Save & Print</button>
            <button type="submit" disabled={saving} className="px-4 py-2 bg-blue-600 text-white rounded font-bold">{saving ? 'Saving...' : 'Save Bilty'}</button>
          </div>
        </div>

        {error && <p className="bg-red-100 text-red-700 p-3 rounded font-bold">{error}</p>}
        {msg && <p className="bg-green-100 text-green-700 p-3 rounded font-bold">{msg}</p>}
        <div className="text-right font-bold">Grand Total: Rs. {total} /-</div>

        {/* LR + Route */}
        <div className="border rounded p-4">
          <h2 className="font-bold text-lg mb-3">LR & Route</h2>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <Input label="LR No. *" name="lr_no" />
            <Input label="LR Date" name="lr_date" type="date" />
            <Input label="From Code" name="from_code" />
            <Input label="From Name" name="from_name" />
            <Input label="To Code" name="to_code" />
            <Input label="To Name" name="to_name" />
            <Select label="Delivery Type" name="delivery_type"><option>DOOR DELIVERY</option><option>GODOWN DELIVERY</option><option>SELF DELIVERY</option></Select>
            <Input label="Issuing Office Address" name="issuing_office" />
            <Input label="Delay Days" name="delay_days" type="number" />
            <Select label="Risk Type" name="risk_type"><option>OWNER RISK</option><option>CARRIER RISK</option></Select>
            <Select label="Load Type" name="load_type"><option>FULL LOAD</option><option>PART LOAD</option></Select>
            <Input label="Distance Kms" name="distance_kms" type="number" />
          </div>
        </div>

        {/* Consignor */}
        <div className="border rounded p-4">
          <h2 className="font-bold text-lg mb-3">Consignor</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Input label="Consignor Name *" name="consignor_name" />
            <Input label="Consignor Address" name="consignor_address" />
            <Input label="Consignor GST" name="consignor_gst" />
            <Input label="Customer Code (Consignor)" name="consignor_code" />
            <Input label="Invoice No." name="invoice_no" />
            <Input label="Invoice Date" name="invoice_date" type="date" />
          </div>
        </div>

        {/* Consignee */}
        <div className="border rounded p-4">
          <h2 className="font-bold text-lg mb-3">Consignee</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Input label="Consignee Name *" name="consignee_name" />
            <Input label="Consignee Address" name="consignee_address" />
            <Input label="Consignee GST" name="consignee_gst" />
            <Input label="Customer Code (Consignee)" name="consignee_code" />
            <Input label="PO No." name="po_no" />
            <Input label="PO Date" name="po_date" type="date" />
          </div>
        </div>

        {/* Vehicle */}
        <div className="border rounded p-4">
          <h2 className="font-bold text-lg mb-3">Lorry / Delivery</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Input label="Lorry No." name="lorry_no" />
            <Input label="Driver Mobile" name="driver_mobile" />
            <Input label="Unloading Party Mobile" name="unloading_party_mobile" />
            <Input label="Delivery Godown Address" name="delivery_godown_address" />
            <Input label="Pickup Address" name="pickup_address" />
          </div>
        </div>

        {/* Goods - Print wale sab field */}
        <div className="border rounded p-4">
          <h2 className="font-bold text-lg mb-3">Goods Details - Print me yahi dikhega</h2>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <Input label="No. of Packages" name="no_of_packages" type="number" />
            <Input label="Method of Packing" name="method_of_packing" />
            <Input label="HSN Code" name="hsn_code" />
            <Input label="Description" name="description" />
            <Input label="Length" name="length" type="number" />
            <Input label="Width" name="width" type="number" />
            <Input label="Height" name="height" type="number" />
            <Input label="No. of Pkgs (Dimension)" name="no_of_pkgs_dimension" type="number" />
            <Input label="Total CFT / CMT" name="total_cft" type="number" />
            <Input label="Actual Wt. (Kgs)" name="actual_weight" type="number" />
            <Input label="Charged Wt. (Kgs)" name="charged_weight" type="number" />
            <Input label="Rate / Fixed" name="rate" type="number" />
            <Input label="Private Marks" name="private_marks" />
            <Input label="E-Way Bill No." name="eway_bill_no" />
            <Input label="E-Way Valid Upto" name="eway_valid_upto" type="date" />
            <Input label="Declared Value" name="declared_value" type="number" />
          </div>
          <button type="button" onClick={handleCalcCFT} className="mt-3 px-3 py-2 bg-gray-200 rounded font-bold text-sm">CFT Calculate Karo</button>
        </div>

        {/* Insurance */}
        <div className="border rounded p-4">
          <h2 className="font-bold text-lg mb-3">Insurance</h2>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <Input label="Insurance Company" name="insurance_company" />
            <Input label="Policy No." name="policy_no" />
            <Input label="Insurance Date" name="insurance_date" type="date" />
            <Input label="Insurance Amount" name="insurance_amount" type="number" />
          </div>
        </div>

        {/* Booking + GST */}
        <div className="border rounded p-4">
          <h2 className="font-bold text-lg mb-3">Booking / Payment</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Select label="Basis of Booking" name="basis_of_booking"><option value="TO_PAY"> (1) To Pay</option><option value="TO_BE_BILLED"> (2) To Be Billed</option><option value="PAID"> (3) Paid</option></Select>
            <Input label="Billed At With M/s" name="billed_at" />
            <Select label="GST Through" name="gst_through"><option>CONSIGNOR</option><option>CONSIGNEE</option><option>NBT.C</option></Select>
          </div>
        </div>

        {/* Charges - Print wale sab charges same naam se */}
        <div className="border rounded p-4">
          <h2 className="font-bold text-lg mb-3">Charges - Print wale sab</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Input label="FREIGHT" name="freight" type="number" />
            <Input label="A.O.C. % / Amount" name="aoc_amount" type="number" />
            <Input label="EOV CHARGES" name="eov_charges" type="number" />
            <Input label="COVER CHARGES" name="cover_charges" type="number" />
            <Input label="MATERIAL MGMT CH" name="material_mgmt_ch" type="number" />
            <Input label="COLLECTION CHARGES" name="collection_charges" type="number" />
            <Input label="DOOR DLY CHARGES" name="door_dly_charges" type="number" />
            <Input label="WITH PASS / CC CHARGES" name="pass_cc_charges" type="number" />
            <Input label="ENROUTE CHARGES" name="enroute_charges" type="number" />
            <Input label="STATISTICAL CHARGES" name="statistical_charges" type="number" />
            <Input label="MISC. CHARGES" name="misc_charges" type="number" />
          </div>
          <div className="mt-4 text-right font-black text-xl">GRAND TOTAL: Rs. {total}</div>
        </div>

        <div className="flex gap-2 justify-end">
          <button type="button" onClick={() => navigate('/consignments')} className="px-4 py-2 bg-gray-600 text-white rounded font-bold">Back</button>
          <button type="button" disabled={saving} onClick={(e) => handleSubmit(e, true)} className="px-4 py-2 bg-green-600 text-white rounded font-bold">Save & Print</button>
          <button type="submit" disabled={saving} className="px-4 py-2 bg-blue-600 text-white rounded font-bold">{saving ? 'Saving...' : 'Save Bilty'}</button>
        </div>
      </form>
    </div>
  );
};

export default BiltyEntry;
