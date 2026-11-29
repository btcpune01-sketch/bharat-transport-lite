import React, { useState, useEffect } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import axios from 'axios';
import api from '../api';
import { getLocalDrafts } from '../utils/offlineDrafts';
import { jsPDF } from 'jspdf';

const API_URL = import.meta.env.VITE_API_URL || '/api';

const preferredMeasurement = (primary, legacy) => {
  const primaryNumber = Number(primary);
  const legacyNumber = Number(legacy);
  if (primary !== null && primary !== undefined && primary !== '' && primaryNumber !== 0) return primary;
  if (legacy !== null && legacy !== undefined && legacy !== '' && legacyNumber !== 0) return legacy;
  return primary ?? legacy ?? 0;
};

const normalizePrintBasis = (d) => {
  const raw = String(
    d?.basis_of_booking ||
    d?.basis_booking ||
    d?.booking_basis ||
    d?.payment_type ||
    d?.payment_status ||
    ''
  )
    .trim()
    .toUpperCase()
    .replace(/[\s_-]+/g, '_');

  if (raw === 'TO_PAY' || raw === 'TOPAY' || raw === '1') return 'TO_PAY';
  if (raw === 'TO_BE_BILLED' || raw === 'TO_BB' || raw === 'TBB' || raw === 'TO_BE_BILL' || raw === 'BILLED' || raw === '2') return 'TO_BE_BILLED';
  if (raw === 'PAID' || raw === '3') return 'PAID';
  return raw || '';
};

const splitRsPs = (val) => {
  const num = parseFloat(val);
  if (!val || Number.isNaN(num) || num === 0) return { rs: '', ps: '' };
  const fixed = num.toFixed(2);
  const [rs, ps] = fixed.split('.');
  return { rs, ps };
};

const numberToIndianWords = (num) => {
  num = Math.floor(Number(num) || 0);
  if (num === 0) return 'Zero';

  const ones = [
    '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
    'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'
  ];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  const twoDigits = (n) => (n < 20 ? ones[n] : tens[Math.floor(n / 10)] + (n % 10 ? ' ' + ones[n % 10] : ''));
  const threeDigits = (n) => {
    let str = '';
    if (Math.floor(n / 100) > 0) {
      str += ones[Math.floor(n / 100)] + ' Hundred';
      if (n % 100 > 0) str += ' ';
    }
    if (n % 100 > 0) str += twoDigits(n % 100);
    return str;
  };

  let result = '';
  const crore = Math.floor(num / 10000000);
  num %= 10000000;
  const lakh = Math.floor(num / 100000);
  num %= 100000;
  const thousand = Math.floor(num / 1000);
  num %= 1000;

  if (crore > 0) result += twoDigits(crore) + ' Crore ';
  if (lakh > 0) result += twoDigits(lakh) + ' Lakh ';
  if (thousand > 0) result += twoDigits(thousand) + ' Thousand ';
  if (num > 0) result += threeDigits(num);

  return result.trim();
};

const amountInWordsText = (amount) => {
  const num = parseFloat(amount);
  if (!num || Number.isNaN(num) || num <= 0) return '';
  const fixed = num.toFixed(2);
  const [rsStr, psStr] = fixed.split('.');
  const rs = parseInt(rsStr, 10) || 0;
  const ps = parseInt(psStr, 10) || 0;
  return (
    'Rupees ' +
    numberToIndianWords(rs) +
    (ps > 0 ? ' and ' + numberToIndianWords(ps) + ' Paise' : '') +
    ' Only'
  );
};

const BiltyPrint = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [bilties, setBilties] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [includeMR, setIncludeMR] = useState(false);
  const [mrData, setMrData] = useState({ party_name: '', amount: '', payment_mode: 'Cash', remarks: '' });
  const [sending, setSending] = useState(false);
  const [copies, setCopies] = useState({
    CONSIGNOR_COPY: true,
    CONSIGNEE_COPY: true,
    LORRY_COPY: true,
    HO_COPY: true
  });

  const formatDate = (dateStr) => {
    if (!dateStr) return '-';
    const dateParts = String(dateStr).match(/^(\d{4})-(\d{2})-(\d{2})/);
    const date = dateParts
      ? new Date(Number(dateParts[1]), Number(dateParts[2]) - 1, Number(dateParts[3]))
      : new Date(dateStr);
    if (Number.isNaN(date.getTime())) return '-';
    const day = String(date.getDate()).padStart(2, '0');
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const year = date.getFullYear();
    return `${day}-${month}-${year}`;
  };

  useEffect(() => {
    if (id) fetchBiltyData();
  }, [id]);

  useEffect(() => {
    if (id) return;
    let active = true;
    setLoading(true);
    api.get('/consignments')
      .then(response => {
        if (active) setBilties([...getLocalDrafts('bilty'), ...(response.data?.data || [])]);
      })
      .catch(err => {
        console.error('Error fetching bilties:', err);
        if (active) setError(err.response?.data?.error || 'Unable to load Bilty records.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [id]);

  const fetchBiltyData = async () => {
    setLoading(true);
    setError('');
    setData(null);
    try {
      const localDraft = getLocalDrafts('bilty').find((draft) => draft.localDraftId === id);
      if (localDraft) {
        setData({
          ...localDraft,
          actual_weight: preferredMeasurement(localDraft.actual_weight, localDraft.act_wt ?? localDraft.actWt),
          charged_weight: preferredMeasurement(localDraft.charged_weight, localDraft.chg_wt ?? localDraft.chgWt),
          no_of_packages: preferredMeasurement(localDraft.no_of_packages, localDraft.package_count),
          length: preferredMeasurement(localDraft.length, localDraft.l),
          width: preferredMeasurement(localDraft.width, localDraft.w),
          height: preferredMeasurement(localDraft.height, localDraft.h),
          method_of_packing: localDraft.method_of_packing || localDraft.package_type || '',
          total_cft: preferredMeasurement(localDraft.total_cft, localDraft.total_cft_cmt ?? localDraft.cft_cmt)
        });
        setLoading(false);
        return;
      }
      const token = localStorage.getItem('token');
      const res = await axios.get(`${API_URL}/consignments/${id}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const bilty = res.data;
      setData({
        ...bilty,
        actual_weight: preferredMeasurement(bilty.actual_weight, bilty.act_wt ?? bilty.actWt),
        charged_weight: preferredMeasurement(bilty.charged_weight, bilty.chg_wt ?? bilty.chgWt),
        no_of_packages: preferredMeasurement(bilty.no_of_packages, bilty.package_count),
        length: preferredMeasurement(bilty.length, bilty.l),
        width: preferredMeasurement(bilty.width, bilty.w),
        height: preferredMeasurement(bilty.height, bilty.h),
        method_of_packing: bilty.method_of_packing || bilty.package_type || '',
        total_cft: preferredMeasurement(bilty.total_cft, bilty.total_cft_cmt ?? bilty.cft_cmt)
      });
      setLoading(false);
    } catch (err) {
      console.error('Error fetching bilty:', err);
      setError(err.response?.data?.error || 'Unable to load this Bilty.');
      setLoading(false);
    }
  };

  const handlePrint = () => {
    window.print();
  };

  const handleBackToList = () => navigate('/consignments');
  const handleBack = () => navigate('/consignments');

  const computeTotal = (d) => {
    if (!d) return '0.00';
    const sum =
      parseFloat(d.freight || 0) +
      parseFloat(d.aoc_percent || 0) +
      parseFloat(d.eov_charges || 0) +
      parseFloat(d.cover_charges || 0) +
      parseFloat(d.material_mgmt_ch || 0) +
      parseFloat(d.material_charges || 0) +
      parseFloat(d.collection_charges || 0) +
      parseFloat(d.door_dly_charges || 0) +
      parseFloat(d.pass_cc_charges || d.with_pass_charges || 0) +
      parseFloat(d.enroute_charges || 0) +
      parseFloat(d.statistical_charges || 0) +
      parseFloat(d.misc_charges || 0);
    return (sum > 0 ? sum : parseFloat(d.grand_total || 0)).toFixed(2);
  };

  const handleWhatsAppShare = async () => {
    if (!data || sending) return;
    setSending(true);
    try {
      const totalAmt = computeTotal(data);
      const mrText = includeMR
        ? `\nMR Party: ${mrData.party_name}\nMR Amount: Rs.${mrData.amount} (${mrData.payment_mode})`
        : '';
      const caption = `*BHARAT TRANSPORT COMPANY - Bilty*\n\nLR No: ${data.lr_no}\nDate: ${formatDate(data.lr_date)}\nConsignor: ${data.consignor_name}\nConsignee: ${data.consignee_name}\nRoute: ${data.from_name} -> ${data.to_name}\nTotal Freight: Rs.${data.grand_total || totalAmt}${mrText}\n\nThank you for choosing us!`;

      const pdf = new jsPDF('p', 'mm', 'a4');
      const copiesList = [];
      if (copies.CONSIGNOR_COPY) copiesList.push('CONSIGNOR COPY');
      if (copies.CONSIGNEE_COPY) copiesList.push('CONSIGNEE COPY');
      if (copies.LORRY_COPY) copiesList.push('LORRY COPY');
      if (copies.HO_COPY) copiesList.push('HO COPY');
      if (copiesList.length === 0) copiesList.push('CONSIGNOR COPY');

      const drawOneCopy = (copyLabel, isFirst) => {
        if (!isFirst) pdf.addPage();
        let y = 10;
        pdf.setFont('helvetica', 'bold'); pdf.setFontSize(16);
        pdf.text('BHARAT TRANSPORT COMPANY', 105, y, { align: 'center' }); y += 6;
        pdf.setFontSize(8); pdf.setFont('helvetica', 'normal');
        pdf.text('Head Office: Ward No. 17, Purana Falsa, Pilani Road, Rajgarh, Churu, Rajasthan 331023', 105, y, { align: 'center' }); y += 4;
        pdf.text('Email: btcpune01@gmail.com | Mob: 9680264231, 6375717265', 105, y, { align: 'center' }); y += 4;
        pdf.text('GST NO: 08CMRPP0955N1Z5 | PAN NO: CMRPP0955N', 105, y, { align: 'center' }); y += 6;
        pdf.setFont('helvetica', 'bold'); pdf.setFontSize(11);
        pdf.text(copyLabel, 105, y, { align: 'center' }); y += 4;
        pdf.setFontSize(9); pdf.text("Goods Carried At Owner's Risk", 105, y, { align: 'center' }); y += 8;
        pdf.setFontSize(10);
        const left = 12, right = 105;
        const row = (lx, label, val, rx) => {
          pdf.setFont('helvetica', 'bold'); pdf.text(label, lx, y);
          pdf.setFont('helvetica', 'normal'); pdf.text(String(val || '-'), lx + 28, y);
          if (rx) { pdf.setFont('helvetica', 'bold'); pdf.text(rx.l, right, y); pdf.setFont('helvetica', 'normal'); pdf.text(String(rx.v || '-'), right + 28, y); }
          y += 6;
        };
        pdf.setFont('helvetica', 'bold'); pdf.text('CONSIGNOR:', left, y); y += 6;
        row(left, 'M/s.', data.consignor_name, { l: 'LR NO:', v: data.lr_no });
        row(left, 'Addr:', data.consignor_address, { l: 'DATE:', v: formatDate(data.lr_date) });
        row(left, 'GST:', data.consignor_gst, { l: 'FROM:', v: data.from_name });
        row(left, 'Inv No:', `${data.invoice_no || '-'}  Dt: ${formatDate(data.invoice_date)}`, { l: 'TO:', v: data.to_name });
        y += 2;
        pdf.setFont('helvetica', 'bold'); pdf.text('CONSIGNEE:', left, y); y += 6;
        row(left, 'M/s.', data.consignee_name, { l: 'LORRY NO:', v: data.lorry_no });
        row(left, 'Addr:', data.consignee_address, { l: 'DRIVER PH:', v: data.driver_mobile });
        row(left, 'GST:', data.consignee_gst, { l: 'DELIVERY:', v: data.delivery_type || 'DOOR DELIVERY' });
        row(left, 'P.O. NO:', data.po_no, null);
        y += 4;
        pdf.setFont('helvetica', 'bold');
        pdf.text(`Pkgs: ${data.no_of_packages || 0}   Method: ${data.method_of_packing || data.package_type || '-'}   HSN: ${data.hsn_code || '-'}`, left, y); y += 6;
        pdf.text(`Act Wt: ${data.actual_weight || 0}   Chg Wt: ${data.charged_weight || 0}   E-Way: ${data.eway_bill_no || '-'}`, left, y); y += 6;
        pdf.text(`Description: ${data.description || data.material_desc || '-'}`, left, y); y += 6;
        pdf.text(`Size LxWxH: ${data.length || '-'} x ${data.width || '-'} x ${data.height || '-'}   CFT: ${data.total_cft || '-'}`, left, y); y += 6;
        pdf.text(`Declared Value: Rs.${data.declared_value || '-'}   Basis: ${normalizePrintBasis(data) === 'TO_BE_BILLED' ? 'TO BB' : normalizePrintBasis(data) === 'TO_PAY' ? 'TO PAY' : normalizePrintBasis(data) === 'PAID' ? 'PAID' : '-'}`, left, y); y += 10;
        pdf.setFont('helvetica', 'bold'); pdf.setFontSize(11); pdf.text('FREIGHT DETAILS', left, y); y += 7;
        pdf.setFontSize(10); pdf.setFont('helvetica', 'normal');
        const f = (l, v) => { pdf.text(l, left, y); pdf.text(`Rs.${v || 0}`, 80, y); y += 6; };
        f('Freight:', data.freight); f('A.O.C:', data.aoc_percent); f('Handling:', data.material_mgmt_ch || data.material_charges);
        f('Collect:', data.collection_charges); f('Door Del:', data.door_dly_charges); f('Other:', data.misc_charges);
        y += 2; pdf.setFont('helvetica', 'bold'); pdf.setFontSize(12);
        pdf.text(`TOTAL: Rs.${totalAmt}/-`, left, y); y += 12;
        pdf.setFontSize(9); pdf.setFont('helvetica', 'normal');
        pdf.text("Rajgarh (Churu) Jurisdiction. Owner's risk. No claim after delivery.", left, y); y += 10;
        pdf.text('For BHARAT TRANSPORT COMPANY', 140, y); y += 10;
        pdf.text('Signature', 140, y);
        if (includeMR) {
          y += 10;
          pdf.setFont('helvetica', 'bold');
          pdf.text(`MR - Party: ${mrData.party_name}  Amt: Rs.${mrData.amount}  Mode: ${mrData.payment_mode}  Remarks: ${mrData.remarks}`, left, y);
        }
      };

      copiesList.forEach((c, i) => drawOneCopy(c, i === 0));

      const pdfBlob = pdf.output('blob');
      const fileName = `Bilty-${data.lr_no || id}.pdf`;
      const pdfFile = new File([pdfBlob], fileName, { type: 'application/pdf' });

      const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
      if (isMobile && navigator.share && navigator.canShare && navigator.canShare({ files: [pdfFile] })) {
        try {
          await navigator.share({ files: [pdfFile], title: `Bilty ${data.lr_no}`, text: caption });
          setSending(false);
          return;
        } catch (shareErr) {
          console.log('Share fail, download pe ja rahe hai:', shareErr);
        }
      }

      const url = URL.createObjectURL(pdfBlob);
      const a = document.createElement('a');
      a.href = url; a.download = fileName;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      window.open(`https://wa.me/?text=${encodeURIComponent(caption)}`, '_blank');
    } catch (err) {
      console.error('WhatsApp PDF Error:', err);
      alert('Kuch gadbad hui: ' + err.message);
    } finally {
      setSending(false);
    }
  };

  if (loading) return <div role="status" className="text-center p-10 text-xl font-bold">Loading Bilty Data...</div>;

  if (!id) {
    return (
      <div className="min-h-screen bg-gray-100 p-4">
        <main className="max-w-5xl mx-auto bg-white rounded-lg shadow p-6">
          <div className="flex justify-between items-center mb-6">
            <h1 className="text-2xl font-bold">Select a Bilty to Print</h1>
            <button onClick={handleBack} className="px-4 py-2 bg-gray-600 text-white rounded-lg">← Back</button>
          </div>
          {error && <p role="alert" className="text-red-700 mb-4">{error}</p>}
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead className="bg-gray-100">
                <tr>
                  <th className="p-3">LR No.</th>
                  <th className="p-3">Date</th>
                  <th className="p-3">Consignor</th>
                  <th className="p-3">Consignee</th>
                  <th className="p-3">Action</th>
                </tr>
              </thead>
              <tbody>
                {bilties.length === 0 ? (
                  <tr><td colSpan="5" className="p-6 text-center text-gray-500">No bilties found.</td></tr>
                ) : bilties.map(bilty => (
                  <tr key={bilty.id || bilty.localDraftId} className="border-t hover:bg-gray-50">
                    <td className="p-3 font-semibold">{bilty.lr_no}</td>
                    <td className="p-3">{formatDate(bilty.lr_date)}</td>
                    <td className="p-3">{bilty.consignor_name || '-'}</td>
                    <td className="p-3">{bilty.consignee_name || '-'}</td>
                    <td className="p-3">
                      <Link className="text-blue-700 underline" to={`/bilty-print/${bilty.id || bilty.localDraftId}`}>Print</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </main>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <div className="text-center bg-white p-6 rounded-lg shadow">
          <p role="alert" className="text-red-700 mb-4">{error || 'Bilty data is unavailable.'}</p>
          <button onClick={handleBackToList} className="px-4 py-2 bg-gray-600 text-white rounded-lg">← Back</button>
        </div>
      </div>
    );
  }

  const total = computeTotal(data);
  const basis = normalizePrintBasis(data);
  const gstThroughVal = String(data.gst_through || '').trim().toUpperCase();

  const chFreight = splitRsPs(data.freight);
  const chAoc = splitRsPs(data.aoc_percent);
  const chEov = splitRsPs(data.eov_charges);
  const chCover = splitRsPs(data.cover_charges);
  const chMaterial = splitRsPs(data.material_mgmt_ch || data.material_charges);
  const chCollect = splitRsPs(data.collection_charges);
  const chDoor = splitRsPs(data.door_dly_charges);
  const chPass = splitRsPs(data.pass_cc_charges || data.with_pass_charges);
  const chEnroute = splitRsPs(data.enroute_charges);
  const chStat = splitRsPs(data.statistical_charges);
  const chMisc = splitRsPs(data.misc_charges);
  const chTotal = splitRsPs(total);

  const BiltySheet = ({ copyLabel }) => (
    <div className="btc-bilty-page">
      <div className="btc-bilty-frame">

        {/* 1. HEADER */}
        <div className="btc-header-row">
          <div className="btc-logo-box">
            {/* Accurate India Map Outline SVG + BTC */}
            <svg viewBox="0 0 200 220" width="66" height="72" xmlns="http://www.w3.org/2000/svg" aria-label="BTC India Map Logo">
              <path
                d="M 62,24 L 68,14 L 78,8 L 91,11 L 99,19 L 109,22 L 108,30 L 99,36 L 97,42 L 106,48 L 116,54 L 127,57 L 133,57 L 134,50 L 140,50 L 141,57 L 149,57 L 154,51 L 166,47 L 178,49 L 184,56 L 176,65 L 171,72 L 170,82 L 165,91 L 160,84 L 156,85 L 152,79 L 145,76 L 147,68 L 140,68 L 136,77 L 133,86 L 126,93 L 118,103 L 106,115 L 99,126 L 97,139 L 95,153 L 89,167 L 82,182 L 75,196 L 71,196 L 65,182 L 58,165 L 52,147 L 47,129 L 44,112 L 43,99 L 39,92 L 36,99 L 29,104 L 20,100 L 16,92 L 24,88 L 14,84 L 17,75 L 28,72 L 34,64 L 26,57 L 34,49 L 44,43 L 48,34 L 44,27 L 53,21 Z"
                fill="none"
                stroke="#c8232c"
                strokeWidth="2.6"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              <text
                x="80"
                y="104"
                textAnchor="middle"
                fill="#c8232c"
                fontFamily="Arial, Helvetica, sans-serif"
                fontSize="26"
                fontWeight="900"
                letterSpacing="0.5"
              >
                BTC
              </text>
            </svg>
          </div>

          <div className="btc-company-box">
            <div className="btc-company-name">BHARAT TRANSPORT COMPANY</div>
            <div className="btc-company-address">
              <div>Head Office: Ward No. 17, Purana Falsa, Pilani Road, Rajgarh, Churu, Rajasthan, 331023</div>
              <div>Email : btcpune01@gmail.com &nbsp;|&nbsp; Mob.: 9680264231, 6375717265</div>
            </div>
            <div className="btc-company-tax">
              PAN No.: <strong>CMRPP0955N</strong> &nbsp; GST No.: <strong>08CMRPP0955N1Z5</strong>
            </div>
          </div>
        </div>

        {/* 2. SCHEDULE / COPY LABEL / CAUTION */}
        <div className="btc-row-2">
          <div className="btc-col-left btc-delay-box">
            <div className="btc-delay-title">SCHEDULE OF DELAY COLLECTION CHARGE</div>
            <div>
              Delay collection charge after{' '}
              <span className="btc-inline-val">{data.delay_days || '...........'}</span>{' '}
              days from today@6/- per day Quintal on charged weight.
            </div>
          </div>

          <div className="btc-col-mid btc-copy-risk-box">
            <div className="btc-copy-type-box">{copyLabel}</div>
            <div className="btc-risk-type-box">{data.risk_type || 'OWNER RISK'}</div>
          </div>

          <div className="btc-col-right btc-caution-box">
            <div>
              <strong>CAUTION :</strong>This consignment will not be detained, diverted, re-routed or re-booked without Consignee Bank&apos;s written permission will be delivered at the destination
            </div>
          </div>
        </div>

        {/* 3. NOTICE / INSURANCE / CN NO */}
        <div className="btc-row-3">
          <div className="btc-col-left btc-notice-box">
            <div className="btc-notice-title">NOTICE</div>
            <div>
              The Consignment covered by this Lorry receipt shall be stored at the destination under the control of the Transport Operator and shall be delivered to or to the order of the Consignee Bank whose name&apos;s mentioned in the Lorry receipt. It will be under no circumstances be delivered to anyone without the written authority from the Consignee Bank or its order, endorsed on the Consignee Copy or on a separate letter of Authority.
            </div>
          </div>

          <div className="btc-col-mid btc-insurance-box">
            <div>
              <div className="btc-ins-title">INSURANCE</div>
              <div className="btc-ins-stmt">The consignor has stated that he has insured/not insured the consignment.</div>
            </div>
            <div className="btc-ins-fields">
              <div className="btc-ins-row"><span>Company</span><span className="btc-val">{data.insurance_company || ''}</span></div>
              <div className="btc-ins-row"><span>Policy No.</span><span className="btc-val">{data.policy_no || ''}</span></div>
              <div className="btc-ins-row"><span>Date</span><span className="btc-val">{data.insurance_date ? formatDate(data.insurance_date) : ''}</span></div>
              <div className="btc-ins-row"><span>Amount</span><span className="btc-val">{data.insurance_amount || ''}</span></div>
            </div>
          </div>

          <div className="btc-col-right btc-cn-right-box">
            <div className="btc-issuing-box">
              <div className="btc-issuing-title">Address of issuing office</div>
              <div className="btc-val-center">{data.issuing_office || data.branch_address || ''}</div>
            </div>
            <div className="btc-cn-no-box">
              <div className="btc-cn-no-title">CONSIGNMENT NOTE NO.</div>
              <div className="btc-cn-no-val">{data.lr_no || ''}</div>
              <div className="btc-cn-date-row">
                <span>Date</span>
                <span className="btc-val">{formatDate(data.lr_date)}</span>
              </div>
            </div>
          </div>
        </div>

        {/* 4 & 5. CONSIGNOR / CONSIGNEE & ROUTE / LORRY */}
        <div className="btc-party-section">
          <div className="btc-party-left">
            {/* Consignor */}
            <div className="btc-consignor-block">
              <div className="btc-party-top-line">
                <span>Consignor&apos;s Full Name &amp; Address:</span>
                <div className="btc-cust-code-wrap">
                  <span>Customer Code :</span>
                  <span className="btc-val">{data.consignor_code || ''}</span>
                </div>
              </div>
              <div className="btc-party-body">
                <div className="btc-party-name">{data.consignor_name || ''}</div>
                <div className="btc-party-addr">{data.consignor_address || ''}</div>
              </div>
              <div className="btc-party-bottom">
                <div className="btc-party-bottom-row">
                  <div className="btc-bottom-left">
                    <span>Invoice No.</span>
                    <span className="btc-val">{data.invoice_no || ''}</span>
                  </div>
                  <div className="btc-bottom-right" />
                </div>
                <div className="btc-party-bottom-row">
                  <div className="btc-bottom-left">
                    <span>Date</span>
                    <span className="btc-val">{data.invoice_date ? formatDate(data.invoice_date) : ''}</span>
                  </div>
                  <div className="btc-bottom-right">
                    <span>GST No.</span>
                    <span className="btc-val">{data.consignor_gst || ''}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Consignee */}
            <div className="btc-consignee-block">
              <div className="btc-party-top-line">
                <span>Consignee/Bank&apos;s Full Name &amp; Address:</span>
                <div className="btc-cust-code-wrap">
                  <span>Customer Code :</span>
                  <span className="btc-val">{data.consignee_code || ''}</span>
                </div>
              </div>
              <div className="btc-party-body">
                <div className="btc-party-name">{data.consignee_name || ''}</div>
                <div className="btc-party-addr">{data.consignee_address || ''}</div>
              </div>
              <div className="btc-party-bottom">
                <div className="btc-party-bottom-row">
                  <div className="btc-bottom-left">
                    <span>Purchase Order No.</span>
                    <span className="btc-val">{data.po_no || ''}</span>
                  </div>
                  <div className="btc-bottom-right" />
                </div>
                <div className="btc-party-bottom-row">
                  <div className="btc-bottom-left">
                    <span>Date</span>
                    <span className="btc-val">{data.po_date ? formatDate(data.po_date) : ''}</span>
                  </div>
                  <div className="btc-bottom-right">
                    <span>GST No.</span>
                    <span className="btc-val">{data.consignee_gst || ''}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="btc-party-right">
            <div className="btc-route-box">
              <div className="btc-route-line">
                <span>From Code &amp; Name:</span>
                <span className="btc-val btc-upper">{data.from_code ? `${data.from_code} - ` : ''}{data.from_name || ''}</span>
              </div>
              <div className="btc-route-line">
                <span>To Code &amp; Name:</span>
                <span className="btc-val btc-upper">{data.to_code ? `${data.to_code} - ` : ''}{data.to_name || ''}</span>
              </div>
              <div className="btc-delivery-box">
                <div className="btc-tiny-row">
                  <span>Delivery Type:</span>
                  <span className="btc-val btc-upper">{data.delivery_type || 'DOOR DELIVERY'}</span>
                </div>
                <div className="btc-tiny-row">
                  <span>Unloading Party Mob. No:</span>
                  <span className="btc-val">{data.unloading_party_mobile || data.unloading_mobile || ''}</span>
                </div>
                <div className="btc-tiny-row">
                  <span>Delivery Godown Address</span>
                  <span className="btc-val">{data.delivery_godown_address || data.godown_address || ''}</span>
                </div>
              </div>
            </div>

            <div className="btc-lorry-box">
              <div className="btc-tiny-row">
                <span>Lorry No.</span>
                <span className="btc-val btc-upper">{data.lorry_no || ''}</span>
              </div>
              <div className="btc-tiny-row">
                <span>Phone No.</span>
                <span className="btc-val">{data.driver_mobile || ''}</span>
              </div>
              <div>
                <div>Unloading by Consignee/</div>
                <div className="btc-tiny-row" style={{ marginTop: '1px' }}>
                  <span>Pickup Address</span>
                  <span className="btc-val">{data.pickup_address || ''}</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* 6. MAIN GOODS & CHARGES TABLE */}
        <div className="btc-main-table">
          {/* Left 40% */}
          <div className="btc-goods-left">
            <div className="btc-pkg-header">
              <div className="btc-pkg-col-1">
                <div className="btc-col-title">No. of Packages</div>
                <div className="btc-pkg-val">{data.no_of_packages || ''}</div>
              </div>
              <div className="btc-pkg-col-2">
                <div className="btc-col-title">Method of Packing</div>
                <div className="btc-pkg-val">{data.method_of_packing || data.package_type || ''}</div>
              </div>
              <div className="btc-pkg-col-3">
                <div className="btc-col-title">HSN Code</div>
                <div className="btc-pkg-val">{data.hsn_code || ''}</div>
              </div>
            </div>

            <div className="btc-desc-header">Description (Said to contain)</div>
            <div className="btc-desc-body">{data.description || data.material_desc || ''}</div>

            <div className="btc-dim-header">Dimension Of Consignment (if Bulky/ODC)</div>
            <div className="btc-dim-grid">
              <div className="btc-dim-cell">
                <span>Length</span>
                <span className="btc-dim-val">{data.length || ''}</span>
              </div>
              <div className="btc-dim-cell">
                <span>Width</span>
                <span className="btc-dim-val">{data.width || ''}</span>
              </div>
              <div className="btc-dim-cell">
                <span>Height</span>
                <span className="btc-dim-val">{data.height || ''}</span>
              </div>
              <div className="btc-dim-cell">
                <span>No.<br />Of<br />Pkgs.</span>
                <span className="btc-dim-val">{data.dim_packages || data.no_of_packages || ''}</span>
              </div>
              <div className="btc-dim-cell">
                <span>Total<br />CFT/CMT</span>
                <span className="btc-dim-val">{data.total_cft || data.total_cft_cmt || data.cft_cmt || ''}</span>
              </div>
            </div>

            <div className="btc-eway-box">
              <div className="btc-eway-top">
                <span>Valid upto</span>
                <span className="btc-val">{data.eway_valid_upto ? formatDate(data.eway_valid_upto) : ''}</span>
              </div>
              <div className="btc-eway-bottom">
                <span>E WAY BILL No.:</span>
                <span className="btc-val">{data.eway_bill_no || ''}</span>
              </div>
            </div>
          </div>

          {/* Middle 28% */}
          <div className="btc-goods-mid">
            <div className="btc-wt-rate-top">
              <div className="btc-wt-actual">
                <div className="btc-col-title">Actual Wt. in Kgs.</div>
                <div className="btc-wt-val">{data.actual_weight || data.act_wt || data.actWt || ''}</div>
              </div>
              <div className="btc-wt-charged">
                <div className="btc-col-title">Charged Wt. in Kgs.</div>
                <div className="btc-wt-val">{data.charged_weight || data.chg_wt || data.chgWt || ''}</div>
              </div>
              <div className="btc-rate-fixed">
                <div className="btc-col-title">Rate</div>
                <div className="btc-col-title" style={{ marginTop: '2px' }}>Fixed</div>
                <div className="btc-rate-val">{data.rate || data.freight_rate || ''}</div>
              </div>
            </div>

            <div className="btc-distance-row">
              <div className="btc-distance-left">
                <span>Distance</span>
                <span className="btc-val" style={{ textAlign: 'right' }}>{data.distance_kms || data.distance || ''}</span>
                <span>Kms.</span>
              </div>
              <div className="btc-distance-right" />
            </div>

            <div className="btc-marks-paid-box">
              <div className="btc-private-marks">
                <div className="btc-col-title" style={{ textAlign: 'center', marginBottom: '2px' }}>Private Marks</div>
                <div className="btc-marks-val">{data.private_marks || ''}</div>
              </div>

              <div className="btc-paid-specify">
                <div className="btc-paid-title">
                  In case of Paid<br />
                  Consignment/Advance Payment<br />
                  Specify
                </div>
                <div className="btc-paid-rows">
                  <div className="btc-paid-row"><span>M.R.No. :</span><span className="btc-val">{data.rv_no || (includeMR ? 'MR' : '')}</span></div>
                  <div className="btc-paid-row"><span>Date :</span><span className="btc-val">{data.rv_dt || ''}</span></div>
                  <div className="btc-paid-row"><span>Amount :</span><span className="btc-val">{includeMR && mrData.amount ? `Rs.${mrData.amount}` : (data.rv_am || '')}</span></div>
                  {includeMR && (
                    <div className="btc-mr-inline">
                      {mrData.party_name && <div>Party: {mrData.party_name}</div>}
                      <div>Mode: {mrData.payment_mode}{mrData.remarks ? ` (${mrData.remarks})` : ''}</div>
                    </div>
                  )}
                </div>
                <div className="btc-load-type">
                  <div style={{ textAlign: 'center' }}>LOAD TYPE</div>
                  <div>{data.load_type || 'FULL LOAD'}</div>
                </div>
              </div>
            </div>
          </div>

          {/* Right 32%: CHARGES TABLE */}
          <div className="btc-charges-col">
            <div className="btc-charge-header">
              <div className="btc-charge-lbl" style={{ fontSize: '7.4pt' }}>CHARGES</div>
              <div className="btc-charge-amt-head">
                <div className="btc-charge-amt-top">Amount</div>
                <div className="btc-charge-amt-sub">
                  <div className="btc-charge-rs-head">Rs.</div>
                  <div className="btc-charge-ps-head">Ps.</div>
                </div>
              </div>
            </div>

            <div className="btc-charge-row">
              <div className="btc-charge-lbl">FREIGHT</div>
              <div className="btc-charge-rs">{chFreight.rs}</div>
              <div className="btc-charge-ps">{chFreight.ps}</div>
            </div>
            <div className="btc-charge-row">
              <div className="btc-charge-lbl">A.O.C. %</div>
              <div className="btc-charge-rs">{chAoc.rs}</div>
              <div className="btc-charge-ps">{chAoc.ps}</div>
            </div>
            <div className="btc-charge-row">
              <div className="btc-charge-lbl">EOV<br />CHARGES</div>
              <div className="btc-charge-rs">{chEov.rs}</div>
              <div className="btc-charge-ps">{chEov.ps}</div>
            </div>
            <div className="btc-charge-row">
              <div className="btc-charge-lbl">COVER<br />CHARGES</div>
              <div className="btc-charge-rs">{chCover.rs}</div>
              <div className="btc-charge-ps">{chCover.ps}</div>
            </div>
            <div className="btc-charge-row">
              <div className="btc-charge-lbl btc-small-lbl">MATERIAL<br />MGMT CH</div>
              <div className="btc-charge-rs">{chMaterial.rs}</div>
              <div className="btc-charge-ps">{chMaterial.ps}</div>
            </div>
            <div className="btc-charge-row">
              <div className="btc-charge-lbl btc-small-lbl">COLLECTION<br />CHARGES</div>
              <div className="btc-charge-rs">{chCollect.rs}</div>
              <div className="btc-charge-ps">{chCollect.ps}</div>
            </div>
            <div className="btc-charge-row">
              <div className="btc-charge-lbl btc-small-lbl">DOOR DLY<br />CHARGES</div>
              <div className="btc-charge-rs">{chDoor.rs}</div>
              <div className="btc-charge-ps">{chDoor.ps}</div>
            </div>
            <div className="btc-charge-row btc-tall-charge">
              <div className="btc-charge-lbl btc-small-lbl">WITH<br />PASS/CC<br />ATTACH CH.</div>
              <div className="btc-charge-rs">{chPass.rs}</div>
              <div className="btc-charge-ps">{chPass.ps}</div>
            </div>
            <div className="btc-charge-row">
              <div className="btc-charge-lbl">ENROUTE<br />CHARGES</div>
              <div className="btc-charge-rs">{chEnroute.rs}</div>
              <div className="btc-charge-ps">{chEnroute.ps}</div>
            </div>
          </div>
        </div>

        {/* 7. SUMMARY: WORDS / DECLARED VALUE / GRAND TOTAL */}
        <div className="btc-summary-section">
          <div className="btc-summary-left">
            <div className="btc-words-row">
              <span>To Pay/Paid/TBB Amount Rs. (in words)</span>
              <span className="btc-words-val">{amountInWordsText(total)}</span>
              <span className="btc-tbb-tag">
                {basis === 'TO_PAY' ? 'TO PAY' : basis === 'PAID' ? 'PAID' : 'TBB'}
              </span>
            </div>

            <div className="btc-declared-box">
              <div className="btc-tiny-row">
                <span>Declared value of goods: Rs.</span>
                <span className="btc-val">{data.declared_value || ''}</span>
              </div>
              <div>
                Basis of Booking:{' '}
                <span className={`btc-basis-opt ${basis === 'TO_PAY' ? 'active' : ''}`}>(1) To Pay</span>{' '}
                <span className={`btc-basis-opt ${basis === 'PAID' ? 'active' : ''}`}>(3) Paid</span>{' '}
                <span className={`btc-basis-opt ${basis === 'TO_BE_BILLED' ? 'active' : ''}`}>(2) To be</span>
              </div>
              <div className="btc-tiny-row">
                <span>Billed at with M/s</span>
                <span className="btc-val">{data.billed_at || data.basis_party || ''}</span>
              </div>
            </div>
          </div>

          <div className="btc-summary-right">
            <div className="btc-summary-charge-row">
              <div className="btc-charge-lbl btc-small-lbl">STATISTICAL<br />CHARGES</div>
              <div className="btc-charge-rs">{chStat.rs}</div>
              <div className="btc-charge-ps">{chStat.ps}</div>
            </div>
            <div className="btc-summary-misc-row">
              <div className="btc-charge-lbl">MISC.<br />CHARGES</div>
              <div className="btc-charge-rs">{chMisc.rs}</div>
              <div className="btc-charge-ps">{chMisc.ps}</div>
            </div>
            <div className="btc-summary-total-row">
              <div className="btc-charge-lbl" style={{ fontSize: '7.2pt' }}>GRAND TOTAL</div>
              <div className="btc-charge-rs btc-total-val">{chTotal.rs}</div>
              <div className="btc-charge-ps btc-total-val">{chTotal.ps}</div>
            </div>
          </div>
        </div>

        {/* 8. FOOTER */}
        <div className="btc-footer-section">
          <div className="btc-footer-left">
            <div className="btc-gst-through">
              GST Through :{' '}
              <span className={`btc-gst-opt ${gstThroughVal.includes('CONSIGNOR') ? 'active' : ''}`}>CONSIGNOR</span>/
              <span className={`btc-gst-opt ${gstThroughVal.includes('CONSIGNEE') ? 'active' : ''}`}>CONSIGNEE</span>/
              <span className={`btc-gst-opt ${gstThroughVal.includes('NBT') ? 'active' : ''}`}>NBT.C</span>:
              {data.gst_through && !['CONSIGNOR', 'CONSIGNEE', 'NBT.C'].some(k => gstThroughVal.includes(k))
                ? ` ${data.gst_through}`
                : ''}
            </div>
            <div className="btc-cheque-note">
              • Payment should be made only<br />
              &nbsp;&nbsp;through A/c Payee Cheque / D D. /in<br />
              &nbsp;&nbsp;favour of
            </div>
          </div>

          <div className="btc-footer-right">
            <div className="btc-footer-company">Bharat Transport Company</div>
            <div className="btc-footer-sign">Signature of Booking Official</div>
          </div>
        </div>

      </div>
    </div>
  );

  return (
    <div className="bg-gray-100 min-h-screen p-4 btc-print-root">
      <style>{`
        .btc-print-root {
          -webkit-print-color-adjust: exact !important;
          print-color-adjust: exact !important;
        }

        .btc-bilty-page {
          width: 210mm;
          height: 296mm;
          background: #ffffff;
          margin: 0 auto 24px;
          padding: 10mm 11mm;
          box-sizing: border-box;
          box-shadow: 0 6px 24px rgba(0, 0, 0, 0.16);
          font-family: Arial, Helvetica, sans-serif;
          color: #111111;
          page-break-after: always;
          overflow: hidden;
        }

        .btc-bilty-page:last-child {
          page-break-after: auto;
        }

        .btc-bilty-frame {
          width: 100%;
          height: 100%;
          border: 1.4px solid #1a1a1a;
          display: flex;
          flex-direction: column;
          box-sizing: border-box;
          overflow: hidden;
        }

        .btc-val {
          font-weight: 700;
          color: #000000;
          font-size: 7.8pt;
          word-break: break-word;
        }

        .btc-upper {
          text-transform: uppercase;
        }

        /* 1. HEADER */
        .btc-header-row {
          display: flex;
          border-bottom: 1.2px solid #1a1a1a;
          height: 25.5mm;
          flex-shrink: 0;
        }

        .btc-logo-box {
          width: 22.5%;
          border-right: 1.2px solid #1a1a1a;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 2px;
        }

        .btc-company-box {
          width: 77.5%;
          padding: 3px 7px 2px;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
        }

        .btc-company-name {
          color: #c8232c;
          font-size: 18.5pt;
          font-weight: 700;
          text-align: center;
          letter-spacing: 0.4px;
          line-height: 1.1;
        }

        .btc-company-address {
          font-size: 8.3pt;
          line-height: 1.3;
          color: #111111;
          padding-left: 3px;
        }

        .btc-company-tax {
          font-size: 8.4pt;
          text-align: right;
          line-height: 1.15;
        }

        .btc-company-tax strong {
          font-size: 9pt;
        }

        /* 2. ROW 2 */
        .btc-row-2 {
          display: flex;
          border-bottom: 1.2px solid #1a1a1a;
          height: 13.5mm;
          flex-shrink: 0;
        }

        .btc-col-left {
          width: 31.3%;
          border-right: 1.2px solid #1a1a1a;
        }

        .btc-col-mid {
          width: 36.7%;
          border-right: 1.2px solid #1a1a1a;
        }

        .btc-col-right {
          width: 32%;
        }

        .btc-delay-box {
          padding: 2px 4px;
          font-size: 6.9pt;
          line-height: 1.18;
          display: flex;
          flex-direction: column;
          justify-content: center;
        }

        .btc-delay-title {
          font-weight: 700;
          text-align: center;
          font-size: 7.2pt;
          margin-bottom: 2px;
        }

        .btc-inline-val {
          font-weight: 700;
        }

        .btc-copy-risk-box {
          display: flex;
          flex-direction: column;
        }

        .btc-copy-type-box {
          flex: 1;
          border-bottom: 1.2px solid #1a1a1a;
          display: flex;
          align-items: center;
          justify-content: center;
          color: #c8232c;
          font-weight: 700;
          font-size: 10pt;
        }

        .btc-risk-type-box {
          height: 5.5mm;
          display: flex;
          align-items: center;
          justify-content: center;
          font-weight: 700;
          font-size: 8pt;
        }

        .btc-caution-box {
          padding: 2px 4px;
          font-size: 6.7pt;
          line-height: 1.18;
          display: flex;
          align-items: center;
        }

        /* 3. ROW 3 */
        .btc-row-3 {
          display: flex;
          border-bottom: 1.2px solid #1a1a1a;
          height: 33mm;
          flex-shrink: 0;
        }

        .btc-notice-box {
          padding: 4px 5px;
          color: #c8232c;
          font-size: 6.8pt;
          line-height: 1.18;
        }

        .btc-notice-title {
          text-align: center;
          font-weight: 700;
          font-size: 8.5pt;
          margin-bottom: 2px;
        }

        .btc-insurance-box {
          padding: 4px 5px;
          font-size: 7.4pt;
          line-height: 1.2;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
        }

        .btc-ins-title {
          text-align: center;
          font-weight: 700;
          font-size: 7.5pt;
        }

        .btc-ins-stmt {
          font-weight: 700;
          font-size: 7pt;
          line-height: 1.15;
        }

        .btc-ins-fields {
          display: flex;
          flex-direction: column;
          gap: 2px;
        }

        .btc-ins-row {
          display: flex;
          align-items: center;
          gap: 5px;
          font-weight: 700;
          font-size: 7.3pt;
        }

        .btc-ins-row > span:first-child {
          width: 52px;
          flex-shrink: 0;
        }

        .btc-cn-right-box {
          display: flex;
          flex-direction: column;
        }

        .btc-issuing-box {
          height: 12.5mm;
          border-bottom: 1.2px solid #1a1a1a;
          padding: 2px 4px;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
        }

        .btc-issuing-title {
          text-align: center;
          font-weight: 700;
          font-size: 7.4pt;
        }

        .btc-val-center {
          text-align: center;
          font-size: 7.4pt;
          font-weight: 700;
          line-height: 1.15;
        }

        .btc-cn-no-box {
          flex: 1;
          padding: 3px 5px;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
        }

        .btc-cn-no-title {
          color: #c8232c;
          font-weight: 700;
          font-size: 9pt;
          text-align: center;
        }

        .btc-cn-no-val {
          text-align: center;
          font-size: 12pt;
          font-weight: 700;
          color: #c8232c;
        }

        .btc-cn-date-row {
          display: flex;
          align-items: center;
          gap: 6px;
          font-weight: 700;
          font-size: 7.8pt;
        }

        /* 4 & 5. CONSIGNOR & CONSIGNEE */
        .btc-party-section {
          display: flex;
          border-bottom: 1.2px solid #1a1a1a;
          flex-shrink: 0;
        }

        .btc-party-left {
          width: 68%;
          border-right: 1.2px solid #1a1a1a;
          display: flex;
          flex-direction: column;
        }

        .btc-party-right {
          width: 32%;
          display: flex;
          flex-direction: column;
        }

        .btc-consignor-block,
        .btc-consignee-block {
          height: 24.5mm;
          padding: 2px 5px;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          box-sizing: border-box;
        }

        .btc-consignor-block {
          border-bottom: 1.2px solid #1a1a1a;
        }

        .btc-party-top-line {
          display: flex;
          justify-content: space-between;
          align-items: center;
          font-size: 7.4pt;
          font-weight: 700;
        }

        .btc-cust-code-wrap {
          width: 44%;
          display: flex;
          align-items: center;
          gap: 4px;
        }

        .btc-party-body {
          flex: 1;
          padding: 1px 0;
          overflow: hidden;
        }

        .btc-party-name {
          font-size: 8.5pt;
          font-weight: 700;
          text-transform: uppercase;
          line-height: 1.15;
        }

        .btc-party-addr {
          font-size: 7.5pt;
          line-height: 1.15;
          color: #111;
        }

        .btc-party-bottom {
          display: flex;
          flex-direction: column;
          gap: 1px;
          font-size: 7.3pt;
          font-weight: 700;
        }

        .btc-party-bottom-row {
          display: flex;
          justify-content: space-between;
          align-items: center;
        }

        .btc-bottom-left {
          width: 55%;
          display: flex;
          align-items: center;
          gap: 5px;
        }

        .btc-bottom-right {
          width: 44%;
          display: flex;
          align-items: center;
          gap: 5px;
        }

        .btc-route-box {
          height: 24.5mm;
          border-bottom: 1.2px solid #1a1a1a;
          display: flex;
          flex-direction: column;
          box-sizing: border-box;
        }

        .btc-route-line {
          height: 5.5mm;
          border-bottom: 1.2px solid #1a1a1a;
          padding: 1px 4px;
          display: flex;
          align-items: center;
          gap: 4px;
          font-size: 7.2pt;
          font-weight: 700;
          overflow: hidden;
        }

        .btc-delivery-box {
          flex: 1;
          padding: 2px 4px;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          font-size: 7pt;
          font-weight: 700;
        }

        .btc-lorry-box {
          height: 24.5mm;
          padding: 2px 4px;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          font-size: 7.1pt;
          font-weight: 700;
          box-sizing: border-box;
        }

        .btc-tiny-row {
          display: flex;
          align-items: center;
          gap: 4px;
          flex-wrap: wrap;
        }

        /* 6. MAIN GOODS & CHARGES TABLE */
        .btc-main-table {
          display: flex;
          border-bottom: 1.2px solid #1a1a1a;
          height: 84.5mm;
          flex-shrink: 0;
        }

        .btc-goods-left {
          width: 40%;
          border-right: 1.2px solid #1a1a1a;
          display: flex;
          flex-direction: column;
        }

        .btc-pkg-header {
          display: flex;
          height: 14.5mm;
          border-bottom: 1.2px solid #1a1a1a;
        }

        .btc-pkg-col-1 {
          width: 30%;
          border-right: 1.2px solid #1a1a1a;
          padding: 2px;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          text-align: center;
        }

        .btc-pkg-col-2 {
          width: 42%;
          border-right: 1.2px solid #1a1a1a;
          padding: 2px;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          text-align: center;
        }

        .btc-pkg-col-3 {
          width: 28%;
          padding: 2px;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          text-align: center;
        }

        .btc-col-title {
          font-size: 7.2pt;
          font-weight: 700;
          line-height: 1.15;
        }

        .btc-pkg-val {
          font-size: 8.5pt;
          font-weight: 700;
          margin-bottom: 2px;
        }

        .btc-desc-header {
          height: 4.5mm;
          border-bottom: 1.2px solid #1a1a1a;
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 7.3pt;
          font-weight: 700;
        }

        .btc-desc-body {
          flex: 1;
          border-bottom: 1.2px solid #1a1a1a;
          padding: 3px 4px;
          font-size: 8.2pt;
          font-weight: 600;
          line-height: 1.25;
          overflow: hidden;
        }

        .btc-dim-header {
          height: 6.5mm;
          border-bottom: 1.2px solid #1a1a1a;
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 7.3pt;
          font-weight: 700;
        }

        .btc-dim-grid {
          display: flex;
          height: 15.5mm;
          border-bottom: 1.2px solid #1a1a1a;
        }

        .btc-dim-cell {
          flex: 1;
          border-right: 1.2px solid #1a1a1a;
          padding: 2px 1px;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          text-align: center;
          font-size: 6.8pt;
          font-weight: 700;
          line-height: 1.1;
        }

        .btc-dim-cell:last-child {
          border-right: none;
          flex: 1.18;
        }

        .btc-dim-val {
          font-size: 7.8pt;
          font-weight: 700;
        }

        .btc-eway-box {
          height: 12mm;
          padding: 2px 4px;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          font-size: 7.2pt;
          font-weight: 700;
        }

        .btc-eway-top {
          display: flex;
          justify-content: flex-end;
          align-items: center;
          gap: 6px;
        }

        .btc-eway-bottom {
          display: flex;
          align-items: center;
          gap: 5px;
        }

        /* Middle 28% */
        .btc-goods-mid {
          width: 28%;
          border-right: 1.2px solid #1a1a1a;
          display: flex;
          flex-direction: column;
        }

        .btc-wt-rate-top {
          display: flex;
          height: 20.4mm;
          border-bottom: 1.2px solid #1a1a1a;
        }

        .btc-wt-actual {
          width: 40%;
          border-right: 1.2px solid #1a1a1a;
          padding: 2px;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          text-align: center;
        }

        .btc-wt-charged {
          width: 40%;
          border-right: 1.2px solid #1a1a1a;
          padding: 2px;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          text-align: center;
        }

        .btc-rate-fixed {
          width: 20%;
          padding: 2px 1px;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          text-align: center;
        }

        .btc-wt-val {
          font-size: 8.5pt;
          font-weight: 700;
          margin-bottom: 4px;
        }

        .btc-rate-val {
          font-size: 7.3pt;
          font-weight: 700;
          margin-bottom: 2px;
        }

        .btc-distance-row {
          display: flex;
          height: 6.4mm;
          border-bottom: 1.2px solid #1a1a1a;
        }

        .btc-distance-left {
          width: 80%;
          border-right: 1.2px solid #1a1a1a;
          padding: 1px 4px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          font-size: 7.2pt;
          font-weight: 700;
        }

        .btc-distance-right {
          width: 20%;
        }

        .btc-marks-paid-box {
          flex: 1;
          display: flex;
        }

        .btc-private-marks {
          width: 40%;
          border-right: 1.2px solid #1a1a1a;
          padding: 2px 3px;
          display: flex;
          flex-direction: column;
        }

        .btc-marks-val {
          font-size: 7.6pt;
          font-weight: 600;
          white-space: pre-wrap;
        }

        .btc-paid-specify {
          width: 60%;
          padding: 2px 3px;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          font-size: 6.6pt;
          line-height: 1.15;
        }

        .btc-paid-title {
          font-weight: 600;
          font-size: 6.4pt;
        }

        .btc-paid-rows {
          display: flex;
          flex-direction: column;
          gap: 2px;
        }

        .btc-paid-row {
          display: flex;
          align-items: center;
          gap: 3px;
          font-weight: 700;
          font-size: 7pt;
        }

        .btc-mr-inline {
          font-size: 6.4pt;
          color: #166534;
          font-weight: 700;
          line-height: 1.1;
          border-top: 1px dashed #86efac;
          padding-top: 1px;
        }

        .btc-load-type {
          font-weight: 700;
          font-size: 7pt;
        }

        /* Right 32%: Charges */
        .btc-charges-col {
          width: 32%;
          display: flex;
          flex-direction: column;
        }

        .btc-charge-header {
          height: 7.6mm;
          border-bottom: 1.2px solid #1a1a1a;
          display: flex;
        }

        .btc-charge-lbl {
          width: 47%;
          border-right: 1.2px solid #1a1a1a;
          display: flex;
          align-items: center;
          justify-content: center;
          text-align: center;
          font-size: 7pt;
          font-weight: 700;
          line-height: 1.05;
          padding: 0 2px;
        }

        .btc-small-lbl {
          font-size: 6.3pt !important;
          line-height: 1.02 !important;
        }

        .btc-charge-amt-head {
          width: 53%;
          display: flex;
          flex-direction: column;
        }

        .btc-charge-amt-top {
          height: 50%;
          border-bottom: 1px solid #1a1a1a;
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 7.2pt;
          font-weight: 700;
        }

        .btc-charge-amt-sub {
          height: 50%;
          display: flex;
        }

        .btc-charge-rs-head {
          width: 63%;
          border-right: 1.2px solid #1a1a1a;
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 7pt;
          font-weight: 700;
        }

        .btc-charge-ps-head {
          width: 37%;
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 7pt;
          font-weight: 700;
        }

        .btc-charge-row {
          display: flex;
          border-bottom: 1.2px solid #1a1a1a;
          height: 6.4mm;
          align-items: stretch;
        }

        .btc-charge-row:last-child {
          border-bottom: none;
          flex: 1;
        }

        .btc-tall-charge {
          height: 7.6mm;
        }

        .btc-charge-rs {
          width: 33.4%;
          border-right: 1.2px solid #1a1a1a;
          display: flex;
          align-items: center;
          justify-content: flex-end;
          padding: 0 4px;
          font-size: 8pt;
          font-weight: 700;
        }

        .btc-charge-ps {
          width: 19.6%;
          display: flex;
          align-items: center;
          justify-content: flex-end;
          padding: 0 3px;
          font-size: 8pt;
          font-weight: 700;
        }

        /* 7. SUMMARY */
        .btc-summary-section {
          display: flex;
          border-bottom: 1.2px solid #1a1a1a;
          height: 23.5mm;
          flex-shrink: 0;
        }

        .btc-summary-left {
          width: 68%;
          border-right: 1.2px solid #1a1a1a;
          display: flex;
          flex-direction: column;
        }

        .btc-words-row {
          height: 6.5mm;
          border-bottom: 1.2px solid #1a1a1a;
          padding: 1px 5px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 5px;
          font-size: 7.2pt;
          font-weight: 700;
        }

        .btc-words-val {
          flex: 1;
          font-size: 7.4pt;
          font-weight: 700;
          overflow: hidden;
          white-space: nowrap;
          text-overflow: ellipsis;
        }

        .btc-tbb-tag {
          font-weight: 700;
          font-size: 7.5pt;
          white-space: nowrap;
        }

        .btc-declared-box {
          flex: 1;
          padding: 2px 5px;
          display: flex;
          flex-direction: column;
          justify-content: space-around;
          font-size: 7.4pt;
          font-weight: 700;
        }

        .btc-basis-opt {
          padding: 0 3px;
          border-radius: 2px;
        }

        .btc-basis-opt.active {
          border: 1.2px solid #c8232c;
          color: #c8232c;
          font-weight: 900;
        }

        .btc-summary-right {
          width: 32%;
          display: flex;
          flex-direction: column;
        }

        .btc-summary-charge-row {
          display: flex;
          height: 6.5mm;
          border-bottom: 1.2px solid #1a1a1a;
        }

        .btc-summary-misc-row {
          display: flex;
          height: 6.8mm;
          border-bottom: 1.2px solid #1a1a1a;
        }

        .btc-summary-total-row {
          display: flex;
          flex: 1;
        }

        .btc-total-val {
          font-size: 8.6pt !important;
          font-weight: 900 !important;
        }

        /* 8. FOOTER */
        .btc-footer-section {
          display: flex;
          flex: 1;
        }

        .btc-footer-left {
          width: 68%;
          border-right: 1.2px solid #1a1a1a;
          padding: 4px 5px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }

        .btc-gst-through {
          font-size: 7.5pt;
          font-weight: 700;
          width: 55%;
        }

        .btc-gst-opt {
          padding: 0 2px;
        }

        .btc-gst-opt.active {
          border: 1.2px solid #c8232c;
          color: #c8232c;
          border-radius: 2px;
        }

        .btc-cheque-note {
          width: 45%;
          color: #c8232c;
          font-size: 6.9pt;
          line-height: 1.25;
          font-weight: 500;
        }

        .btc-footer-right {
          width: 32%;
          padding: 4px 6px;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          align-items: center;
          text-align: center;
        }

        .btc-footer-company {
          color: #c8232c;
          font-size: 9.8pt;
          font-weight: 700;
        }

        .btc-footer-sign {
          font-size: 7.5pt;
          font-weight: 700;
        }

        @page {
          size: A4 portrait;
          margin: 0;
        }

        @media print {
          html,
          body,
          .btc-print-root {
            background: #ffffff !important;
            padding: 0 !important;
            margin: 0 !important;
          }

          .no-print {
            display: none !important;
          }

          .btc-print-area {
            max-width: none !important;
            margin: 0 !important;
            padding: 0 !important;
          }

          .btc-bilty-page {
            margin: 0 !important;
            box-shadow: none !important;
            width: 210mm !important;
            height: 296mm !important;
          }
        }
      `}</style>

      <div className="no-print bg-white p-4 mb-4 rounded shadow flex flex-wrap gap-4 items-center justify-center sticky top-0 z-50">
        <label className="flex items-center gap-2 cursor-pointer font-bold text-sm">
          <input type="checkbox" checked={copies.CONSIGNOR_COPY} onChange={(e) => setCopies({ ...copies, CONSIGNOR_COPY: e.target.checked })} /> CONSIGNOR
        </label>
        <label className="flex items-center gap-2 cursor-pointer font-bold text-sm">
          <input type="checkbox" checked={copies.CONSIGNEE_COPY} onChange={(e) => setCopies({ ...copies, CONSIGNEE_COPY: e.target.checked })} /> CONSIGNEE
        </label>
        <label className="flex items-center gap-2 cursor-pointer font-bold text-sm">
          <input type="checkbox" checked={copies.LORRY_COPY} onChange={(e) => setCopies({ ...copies, LORRY_COPY: e.target.checked })} /> LORRY COPY
        </label>
        <label className="flex items-center gap-2 cursor-pointer font-bold text-sm">
          <input type="checkbox" checked={copies.HO_COPY} onChange={(e) => setCopies({ ...copies, HO_COPY: e.target.checked })} /> HO COPY
        </label>
        <div className="border-l pl-4 flex items-center gap-2">
          <label className="flex items-center gap-2 cursor-pointer font-bold text-blue-700 text-sm">
            <input type="checkbox" checked={includeMR} onChange={(e) => setIncludeMR(e.target.checked)} /> Include MR (Money Receipt)
          </label>
        </div>
        <button onClick={handlePrint} className="bg-gray-800 text-white px-4 py-2 rounded hover:bg-gray-700 font-bold text-sm">SAVE & PRINT</button>
        <button onClick={handleWhatsAppShare} disabled={sending} className="bg-green-600 text-white px-4 py-2 rounded hover:bg-green-700 font-bold text-sm disabled:opacity-60">
          {sending ? 'PDF Ban Rahi Hai...' : 'WhatsApp Send - PDF'}
        </button>
        <button onClick={handleBackToList} className="bg-blue-600 text-white px-4 py-2 rounded hover:bg-blue-700 font-bold text-sm">Back to List</button>
      </div>

      {includeMR && (
        <div className="no-print bg-yellow-50 border-2 border-yellow-400 p-4 mb-4 rounded max-w-4xl mx-auto">
          <h3 className="font-bold text-lg mb-3 text-yellow-800 border-b border-yellow-300 pb-2">Money Receipt (MR) Details - Fill before printing/sending</h3>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <input type="text" placeholder="Party Name" value={mrData.party_name} onChange={(e) => setMrData({ ...mrData, party_name: e.target.value })} className="border border-gray-300 p-2 rounded font-bold" />
            <input type="number" placeholder="Amount (Rs.)" value={mrData.amount} onChange={(e) => setMrData({ ...mrData, amount: e.target.value })} className="border border-gray-300 p-2 rounded font-bold" />
            <select value={mrData.payment_mode} onChange={(e) => setMrData({ ...mrData, payment_mode: e.target.value })} className="border border-gray-300 p-2 rounded font-bold">
              <option value="Cash">Cash</option>
              <option value="UPI">UPI</option>
              <option value="Bank Transfer">Bank Transfer</option>
              <option value="Cheque">Cheque</option>
            </select>
            <input type="text" placeholder="Remarks (e.g., Advance)" value={mrData.remarks} onChange={(e) => setMrData({ ...mrData, remarks: e.target.value })} className="border border-gray-300 p-2 rounded font-bold" />
          </div>
        </div>
      )}

      <div id="print-area" className="btc-print-area">
        {copies.CONSIGNOR_COPY && <BiltySheet copyLabel="CONSIGNOR COPY" />}
        {copies.CONSIGNEE_COPY && <BiltySheet copyLabel="CONSIGNEE COPY" />}
        {copies.LORRY_COPY && <BiltySheet copyLabel="LORRY COPY" />}
        {copies.HO_COPY && <BiltySheet copyLabel="HO COPY" />}
      </div>
    </div>
  );
};

export default BiltyPrint;
