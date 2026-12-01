import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Truck } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../api';
import { useAuth } from '../AuthContext';
import { canDeleteRecords, confirmRecordDeletion, recordDeletionHeaders } from '../utils/recordDeletion';

const Consignments = ({ branchMode = false, branchCode }) => {
  const pageSize = 50;
  const { currentUser } = useAuth();
  const canDelete = branchMode ? true : canDeleteRecords(currentUser?.role);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [consignments, setConsignments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [page, setPage] = useState(1);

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
    fetchConsignments();
  }, [branchMode, branchCode]);

  // ✅ STEP 2 FIX - Server + Local dono milake dikhao
  const fetchConsignments = async () => {
    setLoading(true);
    let serverList = [];
    try {
      const response = await api.get('/consignments', {
        params: branchMode && branchCode ? { branch: branchCode } : undefined
      });
      const dataArray = response.data?.data || response.data || [];
      serverList = Array.isArray(dataArray) ? dataArray : [];
    } catch (err) {
      // Server ne Branch ko roka to bhi List rukegi nahi - Local wali to hai hi
      console.log('Server list fail, Local dikha rahe hai');
    }

    // Local wali Bilty - BiltyEntry se Save hui wali
    let localList = [];
    try {
      const drafts = JSON.parse(localStorage.getItem('bilty_drafts') || '[]');
      const want = String(branchCode || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      localList = drafts.filter(d => {
        if (!branchMode) return true;
        const b1 = String(d.branch_id || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const b2 = String(d.branch_slug || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        // AHMEDABAD / ahmedabad dono same hai
        return b1 === want || b2 === want || b1 === '' || !d.branch_id;
      }).map(d => ({
        ...d,
        id: d.id || d.lr_no,
        status: d.status || 'Booked',
        payment_status: d.payment_status || d.basis_of_booking || 'Unpaid',
      }));
    } catch {}

    // Dono ko milao - Duplicate LR hatake, Local wali pehle
    const map = new Map();
    [...localList, ...serverList].forEach(c => {
      if (c?.lr_no && !map.has(String(c.lr_no))) map.set(String(c.lr_no), c);
    });
    setConsignments([...map.values()]);
    setError('');
    setLoading(false);
  };

  const dateFilter = searchParams.get('filter');
  const filteredConsignments = useMemo(() => {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const normalizedSearch = searchTerm.toLowerCase();
    return consignments.filter(c => {
      const matchesSearch = !normalizedSearch ||
        c.lr_no?.toLowerCase().includes(normalizedSearch) ||
        c.consignor_name?.toLowerCase().includes(normalizedSearch) ||
        c.consignee_name?.toLowerCase().includes(normalizedSearch) ||
        c.from_name?.toLowerCase().includes(normalizedSearch) ||
        c.to_name?.toLowerCase().includes(normalizedSearch);
      const matchesStatus = statusFilter === 'all' || c.status === statusFilter;
      const date = String(c.lr_date || '').slice(0, 10);
      const matchesDate = dateFilter === 'today'
        ? date === today
        : dateFilter === 'month' ? date.startsWith(today.slice(0, 7)) : true;
      return matchesSearch && matchesStatus && matchesDate;
    });
  }, [consignments, searchTerm, statusFilter, dateFilter]);
  const pageCount = Math.max(1, Math.ceil(filteredConsignments.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const visibleConsignments = useMemo(
    () => filteredConsignments.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [filteredConsignments, currentPage]
  );
  const statusCounts = useMemo(() => ({
    booked: consignments.filter(c => c.status === 'Booked').length,
    inTransit: consignments.filter(c => c.status === 'In-Transit').length,
    delivered: consignments.filter(c => c.status === 'Delivered').length,
  }), [consignments]);

  const handleDelete = async (id, lr_no) => {
    if (!confirmRecordDeletion()) return;

    try {
      await api.delete(`/consignments/${id}`, { headers: recordDeletionHeaders });
    } catch (err) {
      console.log('Server delete fail, local se delete kar rahe hai');
    }

    try {
      const drafts = JSON.parse(localStorage.getItem('bilty_drafts') || '[]');
      // ✅ id + localDraftId + lr_no - teeno se match, taaki pakka delete ho
      const left = drafts.filter(d => String(d.id) !== String(id) && String(d.localDraftId) !== String(id) && String(d.lr_no) !== String(lr_no));
      localStorage.setItem('bilty_drafts', JSON.stringify(left));

      const n = parseInt(String(lr_no || '').replace(/\D/g, '') || '0', 10);
      if (n && branchCode) {
        const key = 'btc_used_lr_' + String(branchCode).toUpperCase();
        const used = JSON.parse(localStorage.getItem(key) || '[]').filter(x => Number(x) !== n);
        localStorage.setItem(key, JSON.stringify(used));
      }
      // AHMEDABAD wali key bhi saaf karo - taaki number wapas mile
      if (n) {
        const key2 = 'btc_used_lr_AHMEDABAD';
        try {
          const used2 = JSON.parse(localStorage.getItem(key2) || '[]').filter(x => Number(x) !== n);
          localStorage.setItem(key2, JSON.stringify(used2));
        } catch {}
      }
    } catch {}

    setConsignments(prev => prev.filter(c => String(c.id) !== String(id) && String(c.lr_no) !== String(lr_no)));
    toast.success(`${lr_no} Delete ho gayi ✅`);
    await fetchConsignments();
  };

  const getStatusColor = (status) => {
    switch (status) {
      case 'Delivered': return 'bg-green-100 text-green-800';
      case 'In-Transit': return 'bg-blue-100 text-blue-800';
      case 'Booked': return 'bg-yellow-100 text-yellow-800';
      default: return 'bg-gray-100 text-gray-800';
    }
  };

  if (loading) {
    return (
      <div className="flex justify-center items-center h-64">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  return (
    <div className="container mx-auto p-6">
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-3xl font-bold text-gray-800">Consignments (Bilty)</h1>
        <button
          type="button"
          onClick={() => navigate(branchMode ? `/branch/${encodeURIComponent(branchCode)}/dashboard` : '/dashboard')}
          className="self-start rounded-lg border border-gray-300 bg-white px-4 py-2 font-medium text-gray-700 transition hover:bg-gray-50 sm:self-auto"
        >
          ← Back to Dashboard
        </button>
      </div>

      {error && (
        <div className="bg-red-100 border border-red-400 text-red-700 px-4 py-3 rounded mb-4">
          {error}
          <button onClick={fetchConsignments} className="ml-4 underline">Retry</button>
        </div>
      )}

      <div className="flex flex-col md:flex-row gap-4 mb-6">
        <input
          type="text"
          placeholder="Search by LR no, consignor, consignee, from, to..."
          value={searchTerm}
          onChange={(e) => { setSearchTerm(e.target.value); setPage(1); }}
          className="flex-1 border border-gray-300 rounded-lg px-4 py-2"
        />
        <select
          value={statusFilter}
          onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
          className="border border-gray-300 rounded-lg px-4 py-2"
        >
          <option value="all">All Status</option>
          <option value="Booked">Booked</option>
          <option value="In-Transit">In-Transit</option>
          <option value="Delivered">Delivered</option>
        </select>
        <button
          type="button"
          onClick={() => navigate(branchMode ? `/branch/${encodeURIComponent(branchCode)}/bilty-entry` : '/consignments/new')}
          className="bg-blue-600 text-white px-6 py-2 rounded-lg hover:bg-blue-700 transition whitespace-nowrap flex items-center justify-center gap-2"
        >
          <Truck size={18} aria-hidden="true" />
          Bilty Banao
        </button>
      </div>

      <div className="bg-white shadow-md rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="min-w-full">
            <thead className="bg-gray-100">
              <tr>
                <th className="px-4 py-3 text-left text-sm font-semibold text-gray-700">LR No</th>
                <th className="px-4 py-3 text-left text-sm font-semibold text-gray-700">Date</th>
                <th className="px-4 py-3 text-left text-sm font-semibold text-gray-700">Consignor</th>
                <th className="px-4 py-3 text-left text-sm font-semibold text-gray-700">Consignee</th>
                <th className="px-4 py-3 text-left text-sm font-semibold text-gray-700">From → To</th>
                <th className="px-4 py-3 text-left text-sm font-semibold text-gray-700">Weight</th>
                <th className="px-4 py-3 text-left text-sm font-semibold text-gray-700">Total Amount</th>
                <th className="px-4 py-3 text-left text-sm font-semibold text-gray-700">Payment</th>
                <th className="px-4 py-3 text-left text-sm font-semibold text-gray-700">Status</th>
                <th className="px-4 py-3 text-left text-sm font-semibold text-gray-700">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200">
              {filteredConsignments.length === 0 ? (
                <tr>
                  <td colSpan="10" className="px-4 py-8 text-center text-gray-500">
                    {error ? 'Consignment data is unavailable. Retry to load the list.' : 'No consignments found'}
                  </td>
                </tr>
              ) : (
                visibleConsignments.map((c) => (
                  <tr key={c.id} className="hover:bg-gray-50">
                    <td className="px-4 py-3 text-sm font-medium text-blue-600">{c.lr_no}</td>
                    <td className="px-4 py-3 text-sm text-gray-700">{formatDate(c.lr_date)}</td>
                    <td className="px-4 py-3 text-sm text-gray-700">{c.consignor_name}</td>
                    <td className="px-4 py-3 text-sm text-gray-700">{c.consignee_name}</td>
                    <td className="px-4 py-3 text-sm text-gray-700">{c.from_name} → {c.to_name}</td>
                    <td className="px-4 py-3 text-sm text-gray-700">{Number(c.actual_weight) > 0 ? c.actual_weight : Number(c.act_wt ?? c.actWt) > 0 ? c.act_wt ?? c.actWt : Number(c.charged_weight) > 0 ? c.charged_weight : Number(c.chg_wt ?? c.chgWt) > 0 ? c.chg_wt ?? c.chgWt : c.weight || '-'} kg</td>
                    <td className="px-4 py-3 text-sm text-gray-700">₹{Number(c.grand_total ?? c.freight ?? 0).toLocaleString('en-IN')}</td>
                    <td className="px-4 py-3 text-sm text-gray-700">{c.payment_status || 'Unpaid'}</td>
                    <td className="px-4 py-3">
                      <span className={`px-2 py-1 text-xs font-semibold rounded-full ${getStatusColor(c.status)}`}>
                        {c.status}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3 justify-start">
                        <button
                          type="button"
                          // ✅ FIX - Branch me Print Branch wale raste se, LR No. se
                          onClick={() => navigate(branchMode ? `/branch/${encodeURIComponent(branchCode)}/bilty-print/${c.lr_no}` : `/bilty-print/${c.id}`)}
                          className="text-blue-600 hover:text-blue-800 p-1 transition"
                          title="Print Bilty"
                        >
                          🖨️
                        </button>
                        <button
                          type="button"
                          onClick={() => navigate(branchMode ? `/branch/${encodeURIComponent(branchCode)}/bilty-entry/${c.id}` : `/consignments/${c.id}/edit`)}
                          className="text-green-600 hover:text-green-800 p-1 transition"
                          title="Edit"
                        >
                          ✏️
                        </button>
                        {canDelete && <button
                          type="button"
                          onClick={() => handleDelete(c.id, c.lr_no)}
                          className="text-red-600 hover:text-red-800 p-1 transition"
                          title="Delete"
                        >
                          🗑️
                        </button>}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {filteredConsignments.length > 0 && (
        <div className="flex items-center justify-between gap-4 mt-4">
          <p className="text-sm text-gray-600">
            Showing {(currentPage - 1) * pageSize + 1}-{Math.min(currentPage * pageSize, filteredConsignments.length)} of {filteredConsignments.length}
          </p>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setPage(currentPage - 1)} disabled={currentPage === 1}
              className="rounded border px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50">
              Previous
            </button>
            <span className="text-sm text-gray-700">Page {currentPage} of {pageCount}</span>
            <button type="button" onClick={() => setPage(currentPage + 1)} disabled={currentPage === pageCount}
              className="rounded border px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50">
              Next
            </button>
          </div>
        </div>
      )}

      {!error && <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mt-6">
        <div className="bg-white shadow-md rounded-lg p-4">
          <h3 className="text-sm text-gray-600">Total Consignments</h3>
          <p className="text-2xl font-bold text-gray-800">{consignments.length}</p>
        </div>
        <div className="bg-white shadow-md rounded-lg p-4">
          <h3 className="text-sm text-gray-600">Booked</h3>
          <p className="text-2xl font-bold text-yellow-600">
            {statusCounts.booked}
          </p>
        </div>
        <div className="bg-white shadow-md rounded-lg p-4">
          <h3 className="text-sm text-gray-600">In Transit</h3>
          <p className="text-2xl font-bold text-blue-600">
            {statusCounts.inTransit}
          </p>
        </div>
        <div className="bg-white shadow-md rounded-lg p-4">
          <h3 className="text-sm text-gray-600">Delivered</h3>
          <p className="text-2xl font-bold text-green-600">
            {statusCounts.delivered}
          </p>
        </div>
      </div>}
    </div>
  );
};

export default Consignments;
