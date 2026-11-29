// FINAL - Branch Edit Fix + Party Auto-Save + Auto Party Code + Auto Capital + Smart Zero Clear
import { useState, useEffect, useRef } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import api, { biltyAPI, customerAPI } from '../api'
import toast from 'react-hot-toast'
import { isDatabaseUnavailable, saveLocalDraft } from '../utils/offlineDrafts'
import { formatDateForInput } from '../utils/dateFormatter'
import CreatableBranchSelect from '../components/CreatableBranchSelect'

function CustomSelect({ label, value, onChange, options = [], name, required, searchable = false }) {
  const [isOpen, setIsOpen] = useState(false)
  const [searchText, setSearchText] = useState('')
  const ref = useRef(null)
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (ref.current && !ref.current.contains(event.target)) {
        setIsOpen(false)
        setSearchText('')
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])
  const safeOptions = Array.isArray(options) ? options : []
  const matchedOption = safeOptions.find(
    o => String(o.value) === String(value) || String(o.value).toUpperCase() === String(value || '').toUpperCase()
  )
  const selectedLabel = matchedOption?.label || (label.includes('Select') ? label : `Select ${label}`)
  const visibleOptions = searchable
    ? safeOptions.filter(option => option.label.toLowerCase().includes(searchText.toLowerCase()))
    : safeOptions
  return (
    <div className="relative" ref={ref}>
      <label className="block text-[#1e293b] text-sm font-medium mb-1">{label}{required && ' *'}</label>
      <div onClick={() => {
        setIsOpen(!isOpen)
        if (isOpen) setSearchText('')
      }} className="w-full px-4 py-2 bg-white border border-[#c2cddf] rounded-lg text-[#0f172a] cursor-pointer flex justify-between items-center hover:bg-slate-50 transition">
        <span>{selectedLabel}</span>
        <svg className={`w-4 h-4 transition-transform ${isOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7" /></svg>
      </div>
      {isOpen && (
        <div className="absolute z-50 w-full mt-1 bg-white border border-gray-300 rounded-lg shadow-xl max-h-60 overflow-auto">
          {searchable && <input type="search" value={searchText} onChange={event => setSearchText(event.target.value)} onClick={event => event.stopPropagation()} placeholder="Search Party Name or Code" className="sticky top-0 w-full border-b border-gray-200 bg-white px-4 py-2 text-black outline-none" />}
          {visibleOptions.length
            ? visibleOptions.map((option) => (
              <div key={option.value} onClick={() => { onChange({ target: { name, value: option.value } }); setIsOpen(false); setSearchText('') }} className={`px-4 py-2 cursor-pointer text-black hover:bg-blue-100 ${String(value || '').toUpperCase() === String(option.value).toUpperCase() ? 'bg-blue-500 text-white' : 'bg-white'}`}>{option.label}</div>
            ))
            : <div className="px-4 py-2 text-gray-500">Party nahi mili</div>}
        </div>
      )}
    </div>
  )
}

const formatINR = (num) => {
  const n = parseFloat(num || 0)
  return `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}/-`
}

const numberToWords = (num) => {
  if (!num || num === 0) return 'Zero Only'
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen']
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety']
  const convert = (n) => {
    if (n < 20) return ones[n]
    if (n < 100) return tens[Math.floor(n / 10)] + (n % 10 ? ' ' + ones[n % 10] : '')
    if (n < 1000) return ones[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' and ' + convert(n % 100) : '')
    if (n < 100000) return convert(Math.floor(n / 1000)) + ' Thousand' + (n % 1000 ? ' ' + convert(n % 1000) : '')
    if (n < 10000000) return convert(Math.floor(n / 100000)) + ' Lakh' + (n % 100000 ? ' ' + convert(n % 100000) : '')
    return convert(Math.floor(n / 10000000)) + ' Crore' + (n % 10000000 ? ' ' + convert(n % 10000000) : '')
  }
  const rupees = Math.floor(num)
  const paise = Math.round((num - rupees) * 100)
  let result = 'Rupees ' + convert(rupees)
  if (paise > 0) result += ' and ' + convert(paise) + ' Paise'
  return result + ' Only'
}

const preferStoredMeasurement = (primary, legacy) => {
  const primaryNumber = Number(primary)
  const legacyNumber = Number(legacy)
  if (primary !== null && primary !== undefined && primary !== '' && primaryNumber !== 0) return primary
  if (legacy !== null && legacy !== undefined && legacy !== '' && legacyNumber !== 0) return legacy
  return primary ?? legacy ?? ''
}

const toInputNumber = (val) => {
  if (val === null || val === undefined || val === '' || Number(val) === 0) return ''
  return val
}

const LAST_BILTY_BRANCH_KEY = 'btc_last_bilty_branch'
const PARTY_CACHE_KEY = 'btc_party_cache_v1'

const UPPERCASE_FIELDS = new Set([
  'lr_no', 'branch_code', 'from_name', 'to_code', 'to_name',
  'delivery_type', 'delivery_godown_address', 'pickup_address',
  'consignor_name', 'consignor_address', 'consignor_gst', 'customer_code_consignor',
  'consignee_name', 'consignee_address', 'consignee_gst', 'customer_code_consignee',
  'invoice_no', 'po_no',
  'vehicle_no', 'lorry_no', 'driver_name',
  'method_of_packing', 'package_type', 'hsn_code', 'description',
  'private_marks', 'mr_no', 'load_type', 'eway_bill_no',
  'bill_to_party', 'billed_at_type', 'billed_at', 'gst_through',
  'third_party_name', 'third_party_gstin', 'third_party_gst', 'third_party_address',
  'insurance_company', 'insurance_policy_no'
])

const NUMERIC_FIELDS = new Set([
  'no_of_packages', 'actual_weight', 'charged_weight', 'rate', 'distance',
  'length', 'width', 'height', 'no_of_pkgs_dimension', 'total_cft_cmt',
  'mr_amount', 'freight', 'aoc_amount', 'eov_charges', 'cover_charges',
  'material_mgmt_ch', 'collection_charges', 'door_dly_charges', 'pass_cc_charges',
  'enroute_charges', 'statistical_charges', 'misc_charges', 'declared_value', 'insurance_amount'
])

function readPartyCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(PARTY_CACHE_KEY) || '[]')
    return Array.isArray(raw) ? raw : []
  } catch {
    return []
  }
}

function writePartyCache(list) {
  try {
    localStorage.setItem(PARTY_CACHE_KEY, JSON.stringify(list))
  } catch {}
}

function computeNextPartyCode(list, extraCodes = []) {
  let maxNum = 0
  const check = (code) => {
    const m = String(code || '').match(/(\d+)\s*$/)
    if (m) {
      const n = parseInt(m[1], 10)
      if (n > maxNum) maxNum = n
    }
  }
  list.forEach(c => check(c.customer_code))
  extraCodes.forEach(check)
  return `CUST-${String(maxNum + 1).padStart(3, '0')}`
}

function canonicalBranchCode(value) {
  const code = String(value || '').trim().toUpperCase()
  return ({ PUN: 'PUNE', MUM: 'MUMBAI', DEL: 'DLH', AHM: 'AHMD' })[code] || code
}

function nextBiltyNo(last) {
  const s = String(last || '')
  const m = s.match(/(\d+)\s*$/)
  if (!m) return 'BTC-13079'
  const prefix = s.slice(0, s.length - m[1].length)
  return `${prefix}${String(Number(m[1]) + 1).padStart(m[1].length, '0')}`
}
function biltyNum(v) {
  const m = String(v || '').match(/(\d+)\s*$/)
  return m ? Number(m[1]) : 0
}
function branchFallbackLast(branchCode, branchSlugValue) {
  const key = String(branchCode || branchSlugValue || '').trim().toUpperCase()
  if (key === 'AHMD' || key === 'AHMEDABAD' || key === 'AHM') return 'BTC-13078'
  return null
}

function normalizeBasis(v) {
  const s = String(v || '').trim().toUpperCase().replace(/[\s_-]+/g, '_')
  if (s === 'TO_PAY' || s === 'TOPAY' || s === 'TO_PAY_BASIS' || s === '1') return 'TO_PAY'
  if (s === 'TO_BE_BILLED' || s === 'TO_BE' || s === 'TBB' || s === 'TO_BEBILLED' || s === '2' || s === 'TO_BE_BILL' || s === 'BILLED') return 'TO_BE_BILLED'
  if (s === 'PAID' || s === '3' || s === 'PAYMENT_PAID' || s === 'CLEARED') return 'PAID'
  return s || ''
}
function basisToPaymentStatus(basis) {
  const b = normalizeBasis(basis)
  if (b === 'PAID') return 'paid'
  if (b === 'TO_BE_BILLED') return 'to_be_billed'
  if (b === 'TO_PAY') return 'to_pay'
  return ''
}
const BASIS_OPTIONS = [
  { value: '', label: 'Select Basis' },
  { value: 'TO_PAY', label: '(1) TO PAY' },
  { value: 'TO_BE_BILLED', label: '(2) TO BE BILLED (TBB)' },
  { value: 'PAID', label: '(3) PAID' },
]

const DROP_BEFORE_SAVE = [
  'booking_basis', 'basis_booking', 'total', 'amount', 'total_amount', 'branch',
  'from_code', 'aoc_percent', 'act_wt', 'chg_wt', 'package_count',
  'l', 'w', 'h', 'total_cft', 'cft_cmt',
  'id', 'created_at', 'updated_at', 'branch_name',
  'consignor_select', 'consignee_select'
]

function missingColumnFromError(err) {
  const msg = String(err?.response?.data?.error || err?.message || '')
  const m = msg.match(/column\s+"([^"]+)"\s+of relation/i) || msg.match(/column\s+"([^"]+)"\s+does not exist/i) || msg.match(/column\s+([a-z_0-9]+)\s+does not exist/i)
  return m ? m[1] : null
}

export default function BiltyEntry({ branchMode = false, branchCode: branchSlug, id: idProp, biltyId: biltyIdProp }) {
  const navigate = useNavigate()
  const params = useParams()
  const id = idProp || biltyIdProp || params.id
  const branchSlugValue = branchSlug || params.branchCode || params.branchSlug
  const branchPath = (path) => branchMode ? `/branch/${encodeURIComponent(branchSlugValue)}/${path}` : `/${path}`
  const [branchCode, setBranchCode] = useState('')
  const [branchName, setBranchName] = useState('')
  const [branchId, setBranchId] = useState(null)
  const [loading, setLoading] = useState(false)
  const [numberLoading, setNumberLoading] = useState(true)
  const lrGenerationRequest = useRef(0)
  const [isLrEditable, setIsLrEditable] = useState(false)
  const [mrActive, setMrActive] = useState(false)
  const [customers, setCustomers] = useState([])

  const [formData, setFormData] = useState({
    lr_no: '', lr_date: formatDateForInput(new Date()), branch_code: '', from_name: '', to_code: '', to_name: '',
    delivery_type: 'DOOR DELIVERY', unloading_party_mobile: '', delivery_godown_address: '', pickup_address: '',
    consignor_name: '', consignor_address: '', consignor_gst: '', consignor_mobile: '', customer_code_consignor: '',
    consignee_name: '', consignee_address: '', consignee_gst: '', consignee_mobile: '', customer_code_consignee: '',
    invoice_no: '', invoice_date: '', po_no: '', po_date: '',
    vehicle_no: '', lorry_no: '', driver_name: '', driver_mobile: '',
    no_of_packages: '', method_of_packing: '', package_type: '', hsn_code: '', description: '', actual_weight: '', charged_weight: '', rate: '', distance: '',
    length: '', width: '', height: '', no_of_pkgs_dimension: '', total_cft_cmt: '',
    private_marks: '', mr_no: '', mr_date: '', mr_amount: '', load_type: 'PART LOAD',
    freight: '', aoc_amount: '', eov_charges: '', cover_charges: '', material_mgmt_ch: '',
    collection_charges: '', door_dly_charges: '', pass_cc_charges: '', enroute_charges: '',
    statistical_charges: '', misc_charges: '', grand_total: 0,
    eway_bill_no: '', eway_valid_upto: '',
    declared_value: '', basis_of_booking: '', bill_to_party: '', billed_at_type: '', billed_at: '', gst_through: '', amount_in_words: '',
    third_party_name: '', third_party_gstin: '', third_party_gst: '', third_party_address: '',
    insurance_status: 'Not Insured', insurance_company: '', insurance_policy_no: '', insurance_date: '', insurance_amount: '',
    created_by: localStorage.getItem('user') ? JSON.parse(localStorage.getItem('user')).username || 'Admin' : 'Admin'
  })

  useEffect(() => {
    if (!branchMode) return
    let active = true
    try {
      const sessionBranch = JSON.parse(localStorage.getItem('branch_session') || 'null')?.branch
      const loadBranch = async () => {
        let branch = sessionBranch?.url_slug === branchSlugValue ? sessionBranch : null
        if (!branch?.id || !branch?.branch_code) {
          const response = await api.get(`/branches/slug/${encodeURIComponent(branchSlugValue)}`)
          branch = response.data?.branch
        }
        if (!active || !branch?.id || !branch?.branch_code) throw new Error('The selected branch could not be loaded.')
        setBranchId(Number(branch.id))
        setBranchCode(String(branch.branch_code).toUpperCase())
        setBranchName(String(branch.branch_name || branch.name || '').toUpperCase())
        setFormData(previous => ({ ...previous, branch_id: Number(branch.id), branch_code: String(branch.branch_code).toUpperCase() }))
        try { localStorage.setItem(LAST_BILTY_BRANCH_KEY, branch.branch_code) } catch (error) { console.warn('Unable to remember the assigned Bilty branch:', error) }
      }
      loadBranch().catch(error => {
        if (active) { console.error('Unable to load the branch for Bilty entry:', error); toast.error('Unable to load the selected branch.') }
      })
    } catch (error) {
      console.error('Unable to load the branch code for Bilty entry:', error)
      toast.error('Unable to load the branch assigned to this session.')
    }
    return () => { active = false }
  }, [branchMode, branchSlugValue])

  useEffect(() => {
    if (branchMode || id) return undefined
    let active = true
    api.get('/branches/public')
      .then(response => {
        const branches = response.data?.data
        if (!Array.isArray(branches)) throw new Error('The server returned an invalid branch list.')
        let user = {}
        try { user = JSON.parse(localStorage.getItem('user') || '{}') } catch (error) { console.warn('Unable to read the current user branch preference:', error) }
        const userBranchId = String(user.branch_id || user.branchId || '')
        const userBranchCode = canonicalBranchCode(user.branch_code || user.branchCode || '')
        const lastBranch = localStorage.getItem(LAST_BILTY_BRANCH_KEY) || ''
        const findByCode = code => branches.find(branch =>
          canonicalBranchCode(branch.branch_code) === canonicalBranchCode(code) ||
          String(branch.id) === String(code) ||
          String(branch.url_slug || '').toLowerCase() === String(code).toLowerCase()
        )
        const selectedBranch = branches.find(branch => userBranchId && String(branch.id) === userBranchId)
          || (userBranchCode ? findByCode(userBranchCode) : null)
          || (lastBranch ? findByCode(lastBranch) : null)
        if (!active || !selectedBranch) return
        const code = String(selectedBranch.branch_code).toUpperCase()
        setBranchId(Number(selectedBranch.id))
        setBranchCode(code)
        setBranchName(String(selectedBranch.branch_name || selectedBranch.name || '').toUpperCase())
        setFormData(previous => ({ ...previous, branch_id: Number(selectedBranch.id), branch_code: code }))
        localStorage.setItem(LAST_BILTY_BRANCH_KEY, code)
      })
      .catch(error => { if (active) console.warn('Unable to initialize the Bilty branch selection:', error) })
    return () => { active = false }
  }, [branchMode, id])

  useEffect(() => {
    fetchCustomers()
    if (!id) return
    setNumberLoading(true)
    biltyAPI.getById(id)
      .then(({ data }) => {
        if (!data || !data.id) throw new Error('The server returned invalid Bilty details')
        const { from_code: _fromCode, aoc_percent: _aocPercent, ...savedData } = data
        const billToParty = String(savedData.bill_to_party || savedData.billed_at_type || '').toUpperCase()
        const total = ['freight', 'aoc_amount', 'eov_charges', 'cover_charges', 'material_mgmt_ch', 'collection_charges', 'door_dly_charges', 'pass_cc_charges', 'enroute_charges', 'statistical_charges', 'misc_charges'].reduce((sum, field) => sum + (parseFloat(savedData[field]) || 0), 0)
        setFormData(previous => ({
          ...previous,
          ...savedData,
          from_name: String(savedData.from_name || '').toUpperCase(),
          to_code: String(savedData.to_code || '').toUpperCase(),
          to_name: String(savedData.to_name || '').toUpperCase(),
          delivery_type: String(savedData.delivery_type || 'DOOR DELIVERY').toUpperCase(),
          load_type: String(savedData.load_type || 'PART LOAD').toUpperCase(),
          consignor_name: String(savedData.consignor_name || '').toUpperCase(),
          consignor_address: String(savedData.consignor_address || '').toUpperCase(),
          consignor_gst: String(savedData.consignor_gst || '').toUpperCase(),
          customer_code_consignor: String(savedData.customer_code_consignor || '').toUpperCase(),
          consignee_name: String(savedData.consignee_name || '').toUpperCase(),
          consignee_address: String(savedData.consignee_address || '').toUpperCase(),
          consignee_gst: String(savedData.consignee_gst || '').toUpperCase(),
          customer_code_consignee: String(savedData.customer_code_consignee || '').toUpperCase(),
          vehicle_no: String(savedData.vehicle_no || savedData.lorry_no || '').toUpperCase(),
          lorry_no: String(savedData.vehicle_no || savedData.lorry_no || '').toUpperCase(),
          description: String(savedData.description || '').toUpperCase(),
          actual_weight: toInputNumber(preferStoredMeasurement(savedData.actual_weight, savedData.act_wt)),
          charged_weight: toInputNumber(preferStoredMeasurement(savedData.charged_weight, savedData.chg_wt)),
          no_of_packages: toInputNumber(preferStoredMeasurement(savedData.no_of_packages, savedData.package_count)),
          rate: toInputNumber(savedData.rate),
          distance: toInputNumber(savedData.distance),
          length: toInputNumber(preferStoredMeasurement(savedData.length, savedData.l)),
          width: toInputNumber(preferStoredMeasurement(savedData.width, savedData.w)),
          height: toInputNumber(preferStoredMeasurement(savedData.height, savedData.h)),
          no_of_pkgs_dimension: toInputNumber(savedData.no_of_pkgs_dimension),
          method_of_packing: String(savedData.method_of_packing || savedData.package_type || '').toUpperCase(),
          package_type: String(savedData.package_type || savedData.method_of_packing || '').toUpperCase(),
          total_cft_cmt: toInputNumber(preferStoredMeasurement(savedData.total_cft_cmt, savedData.total_cft ?? savedData.cft_cmt)),
          freight: toInputNumber(savedData.freight),
          aoc_amount: toInputNumber(savedData.aoc_amount),
          eov_charges: toInputNumber(savedData.eov_charges),
          cover_charges: toInputNumber(savedData.cover_charges),
          material_mgmt_ch: toInputNumber(savedData.material_mgmt_ch),
          collection_charges: toInputNumber(savedData.collection_charges),
          door_dly_charges: toInputNumber(savedData.door_dly_charges),
          pass_cc_charges: toInputNumber(savedData.pass_cc_charges),
          enroute_charges: toInputNumber(savedData.enroute_charges),
          statistical_charges: toInputNumber(savedData.statistical_charges),
          misc_charges: toInputNumber(savedData.misc_charges),
          declared_value: toInputNumber(savedData.declared_value),
          mr_amount: toInputNumber(savedData.mr_amount),
          insurance_amount: toInputNumber(savedData.insurance_amount),
          lr_date: savedData.lr_date ? formatDateForInput(savedData.lr_date) : previous.lr_date,
          invoice_date: savedData.invoice_date ? formatDateForInput(savedData.invoice_date) : '',
          po_date: savedData.po_date ? formatDateForInput(savedData.po_date) : '',
          mr_date: savedData.mr_date ? formatDateForInput(savedData.mr_date) : '',
          insurance_date: savedData.insurance_date ? formatDateForInput(savedData.insurance_date) : '',
          eway_valid_upto: savedData.eway_valid_upto ? formatDateForInput(savedData.eway_valid_upto) : '',
          bill_to_party: billToParty,
          gst_through: String(savedData.gst_through || '').toUpperCase(),
          basis_of_booking: normalizeBasis(savedData.basis_of_booking || savedData.basis_booking || savedData.payment_status || savedData.payment_type || (billToParty === 'PAID' ? 'PAID' : '')),
          third_party_name: String(savedData.third_party_name || '').toUpperCase(),
          third_party_gstin: String(savedData.third_party_gstin || savedData.third_party_gst || '').toUpperCase(),
          third_party_gst: String(savedData.third_party_gstin || savedData.third_party_gst || '').toUpperCase(),
          third_party_address: String(savedData.third_party_address || '').toUpperCase(),
          grand_total: total,
          amount_in_words: numberToWords(total)
        }))
        setBranchId(Number(data.branch_id) || null)
        setBranchCode(String(data.branch_code || '').toUpperCase())
        setBranchName(String(data.branch_name || data.branch_code || '').toUpperCase())
        setIsLrEditable(true)
        setMrActive(Boolean(data.mr_active))
      })
      .catch(err => { console.error('Failed to load Bilty:', err); toast.error(err.response?.data?.error || 'Failed to load Bilty') })
      .finally(() => setNumberLoading(false))
  }, [id])

  useEffect(() => {
    if (id) return
    if (!branchCode) { setNumberLoading(false); setFormData(previous => ({ ...previous, lr_no: '' })); return }
    generateLRNo(branchCode)
  }, [id, branchCode])

  const fetchCustomers = async () => {
    const cached = readPartyCache()
    try {
      const res = await customerAPI.getAll()
      const data = Array.isArray(res.data) ? res.data : res.data?.data
      if (!Array.isArray(data)) throw new Error('Customer API returned an invalid response')
      const apiCustomers = data.map(customer => {
        const cid = customer.id ?? customer.customer_id
        const customerCode = String(customer.customer_code || customer.party_code || customer.code || '').trim().toUpperCase()
        return {
          ...customer,
          id: cid,
          customer_name: String(customer.customer_name || customer.party_name || customer.name || '').trim().toUpperCase(),
          customer_code: customerCode || (cid ? `CUST-${String(cid).padStart(3, '0')}` : ''),
          address: String(customer.address || customer.party_address || '').trim().toUpperCase(),
          mobile: String(customer.mobile || customer.phone || '').trim(),
          gst_no: String(customer.gst_no || customer.gst || customer.party_gst || '').trim().toUpperCase()
        }
      })
      // Merge cached parties (keeping cached customer_code if API lacked one)
      const merged = [...apiCustomers]
      cached.forEach(cp => {
        const matchIdx = merged.findIndex(ap => ap.customer_name === cp.customer_name && cp.customer_name)
        if (matchIdx >= 0) {
          if (!merged[matchIdx].customer_code && cp.customer_code) merged[matchIdx].customer_code = cp.customer_code
          if (!merged[matchIdx].address && cp.address) merged[matchIdx].address = cp.address
          if (!merged[matchIdx].mobile && cp.mobile) merged[matchIdx].mobile = cp.mobile
          if (!merged[matchIdx].gst_no && cp.gst_no) merged[matchIdx].gst_no = cp.gst_no
        } else if (cp.customer_name) {
          merged.push(cp)
        }
      })
      setCustomers(merged)
    } catch (err) {
      console.error('Failed to load customers:', err)
      setCustomers(cached)
    }
  }

  const generateLRNo = async (selectedBranch = branchCode) => {
    const requestId = ++lrGenerationRequest.current
    if (!selectedBranch) { setNumberLoading(false); setFormData(prev => ({ ...prev, lr_no: '' })); return }
    setNumberLoading(true)
    setFormData(prev => ({ ...prev, lr_no: '' }))
    const fallbackLast = branchMode ? branchFallbackLast(selectedBranch, branchSlugValue) : null
    const fallbackNext = fallbackLast ? nextBiltyNo(fallbackLast) : null
    try {
      const response = await biltyAPI.getNextNumber({ branch: selectedBranch })
      let nextLrNo = response.data?.lr_no || response.data?.data?.lr_no
      if (!nextLrNo) throw new Error('invalid')
      if (branchMode && fallbackNext && biltyNum(nextLrNo) < biltyNum(fallbackNext)) {
        nextLrNo = fallbackNext
      }
      if (branchMode) {
        try {
          const savedKey = `btc_last_bilty_${String(branchSlugValue || selectedBranch).toLowerCase()}`
          const savedLast = localStorage.getItem(savedKey)
          if (savedLast && biltyNum(nextLrNo) <= biltyNum(savedLast)) {
            nextLrNo = nextBiltyNo(savedLast)
          }
          if (fallbackNext && biltyNum(nextLrNo) < biltyNum(fallbackNext)) nextLrNo = fallbackNext
        } catch (e) {}
      }
      if (requestId !== lrGenerationRequest.current) return
      setFormData(prev => ({ ...prev, lr_no: String(nextLrNo).toUpperCase() }))
      if (response.data?.branch_id) setBranchId(Number(response.data.branch_id))
      setIsLrEditable(Boolean(response.data?.fallback))
    } catch (err) {
      if (requestId !== lrGenerationRequest.current) return
      console.warn('Unable to query the branch LR series; save will request a database-generated number:', err)
      if (branchMode && fallbackNext) {
        setFormData(prev => ({ ...prev, lr_no: String(fallbackNext).toUpperCase() }))
        setIsLrEditable(false)
      } else {
        setFormData(prev => ({ ...prev, lr_no: '' }))
        setIsLrEditable(true)
      }
    } finally { if (requestId === lrGenerationRequest.current) setNumberLoading(false) }
  }

  const fillPartyFields = (type, customer) => {
    setFormData(prev => ({
      ...prev,
      [`${type}_name`]: String(customer.customer_name || customer.party_name || customer.name || '').toUpperCase(),
      [`${type}_address`]: String(customer.address || customer.party_address || '').toUpperCase(),
      [`${type}_mobile`]: customer.mobile || customer.phone || '',
      [`${type}_gst`]: String(customer.gst_no || customer.gst || customer.party_gst || '').toUpperCase(),
      [`customer_code_${type}`]: String(customer.customer_code || customer.party_code || customer.code || '').toUpperCase()
    }))
  }

  const handleNumericFocus = (e) => {
    const { name, value } = e.target
    if (value === '0' || value === '0.00' || Number(value) === 0) {
      setFormData(prev => ({ ...prev, [name]: '' }))
    }
  }

  const handleChange = (e) => {
    const { name, value } = e.target
    let nextValue = value

    if (UPPERCASE_FIELDS.has(name)) {
      nextValue = String(value).toUpperCase()
    } else if (NUMERIC_FIELDS.includes(name)) {
      // Remove accidental leading zero like 0500 -> 500
      nextValue = String(value).replace(/^0+(?=\d)/, '')
    }

    setFormData(prev => {
      const newData = { ...prev, [name]: nextValue }
      if (name === 'vehicle_no' || name === 'lorry_no') { newData.vehicle_no = nextValue; newData.lorry_no = nextValue }
      if (name === 'method_of_packing' || name === 'package_type') { newData.method_of_packing = nextValue; newData.package_type = nextValue }

      // Auto-fill if typed Party Name matches a saved party
      if (name === 'consignor_name' || name === 'consignee_name') {
        const type = name === 'consignor_name' ? 'consignor' : 'consignee'
        const cleanTyped = nextValue.trim()
        const matched = customers.find(c => c.customer_name && c.customer_name === cleanTyped)
        if (matched) {
          newData[`${type}_address`] = matched.address || newData[`${type}_address`]
          newData[`${type}_mobile`] = matched.mobile || newData[`${type}_mobile`]
          newData[`${type}_gst`] = matched.gst_no || newData[`${type}_gst`]
          newData[`customer_code_${type}`] = matched.customer_code || newData[`customer_code_${type}`]
        }
      }

      // Auto-fill if typed Customer Code matches a saved party
      if (name === 'customer_code_consignor' || name === 'customer_code_consignee') {
        const type = name === 'customer_code_consignor' ? 'consignor' : 'consignee'
        const cleanCode = nextValue.trim()
        const matched = customers.find(c => c.customer_code && c.customer_code === cleanCode)
        if (matched) {
          newData[`${type}_name`] = matched.customer_name || ''
          newData[`${type}_address`] = matched.address || ''
          newData[`${type}_mobile`] = matched.mobile || ''
          newData[`${type}_gst`] = matched.gst_no || ''
        }
      }

      if (name === 'charged_weight' || name === 'rate') {
        const w = parseFloat(name === 'charged_weight' ? nextValue : prev.charged_weight) || 0
        const r = parseFloat(name === 'rate' ? nextValue : prev.rate) || 0
        const prevAutoFreight = (parseFloat(prev.charged_weight) || 0) * (parseFloat(prev.rate) || 0)
        if ((parseFloat(prev.freight) || 0) === 0 || (parseFloat(prev.freight) || 0) === prevAutoFreight) {
          newData.freight = w * r > 0 ? w * r : ''
        }
      }

      if (['length', 'width', 'height', 'no_of_pkgs_dimension'].includes(name)) {
        const l = parseFloat(name === 'length' ? nextValue : prev.length) || 0
        const w = parseFloat(name === 'width' ? nextValue : prev.width) || 0
        const h = parseFloat(name === 'height' ? nextValue : prev.height) || 0
        const qty = parseFloat(name === 'no_of_pkgs_dimension' ? nextValue : prev.no_of_pkgs_dimension) || 0
        const cft = l * w * h * qty
        newData.total_cft_cmt = cft > 0 ? cft : ''
      }

      const chargeFields = ['freight', 'aoc_amount', 'eov_charges', 'cover_charges', 'material_mgmt_ch', 'collection_charges', 'door_dly_charges', 'pass_cc_charges', 'enroute_charges', 'statistical_charges', 'misc_charges']
      if (chargeFields.includes(name) || name === 'charged_weight' || name === 'rate') {
        const total = chargeFields.reduce((sum, field) => sum + (parseFloat(newData[field]) || 0), 0)
        newData.grand_total = total
        newData.amount_in_words = numberToWords(total)
      }
      return newData
    })
  }

  // Auto-generate Party Code when user finishes typing a new Party Name
  const handlePartyBlur = (type) => {
    setFormData(prev => {
      const nameVal = String(prev[`${type}_name`] || '').trim().toUpperCase()
      if (!nameVal) return prev
      const existing = customers.find(c => c.customer_name === nameVal)
      if (existing) {
        return {
          ...prev,
          [`${type}_address`]: prev[`${type}_address`] || existing.address || '',
          [`${type}_mobile`]: prev[`${type}_mobile`] || existing.mobile || '',
          [`${type}_gst`]: prev[`${type}_gst`] || existing.gst_no || '',
          [`customer_code_${type}`]: prev[`customer_code_${type}`] || existing.customer_code || ''
        }
      }
      if (!prev[`customer_code_${type}`]) {
        const otherCode = type === 'consignor' ? prev.customer_code_consignee : prev.customer_code_consignor
        const newCode = computeNextPartyCode(customers, [otherCode])
        return { ...prev, [`customer_code_${type}`]: newCode }
      }
      return prev
    })
  }

  const handleBasisChange = (e) => {
    const basis = normalizeBasis(e.target.value)
    setFormData(prev => {
      const next = { ...prev, basis_of_booking: basis, payment_status: basisToPaymentStatus(basis), payment_type: basis }
      if (basis === 'PAID') {
        next.bill_to_party = 'PAID'
        next.billed_at_type = 'PAID'
        next.billed_at = 'PAID'
        next.gst_through = prev.gst_through || 'PAID'
      } else if (prev.bill_to_party === 'PAID' && basis !== 'PAID') {
        next.bill_to_party = ''
        next.billed_at_type = ''
        next.billed_at = ''
      }
      return next
    })
  }

  const handleCustomerSelect = (type, customerId) => {
    const customer = customers.find(c => String(c.id) === String(customerId))
    if (customer) {
      fillPartyFields(type, customer)
    }
  }

  const handleBranchSelect = (type, branch) => {
    const upperCode = String(branch.code || '').toUpperCase()
    const upperName = String(branch.name || '').toUpperCase()
    if (type === 'branch') {
      setBranchCode(upperCode)
      setBranchName(upperName)
      setBranchId(Number(branch.id) || null)
      if (branch.id) { try { localStorage.setItem(LAST_BILTY_BRANCH_KEY, upperCode) } catch (error) { console.warn('Unable to remember the last selected Bilty branch:', error) } }
    }
    setFormData(prev => {
      const next = { ...prev, [`${type}_code`]: upperCode }
      if (type === 'branch' && branch.id) next.branch_id = Number(branch.id)
      if (type === 'from' || type === 'to') next[`${type}_name`] = upperName
      return next
    })
  }

  const savePartyIfNew = async (name, mobile, address, gst, code) => {
    const cleanName = String(name || '').trim().toUpperCase()
    if (!cleanName) return
    const cleanMobile = String(mobile || '').trim()
    const cleanAddress = String(address || '').trim().toUpperCase()
    const cleanGst = String(gst || '').trim().toUpperCase()
    const cleanCode = String(code || '').trim().toUpperCase() || computeNextPartyCode(customers)

    const newPartyObj = {
      id: `LOCAL-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      customer_name: cleanName,
      customer_code: cleanCode,
      mobile: cleanMobile,
      address: cleanAddress,
      gst_no: cleanGst
    }

    // Always update local cache & state so next bilty auto-fills immediately
    const cacheList = readPartyCache()
    const idx = cacheList.findIndex(c => c.customer_name === cleanName || (cleanCode && c.customer_code === cleanCode))
    if (idx >= 0) {
      cacheList[idx] = { ...cacheList[idx], ...newPartyObj, id: cacheList[idx].id }
    } else {
      cacheList.push(newPartyObj)
    }
    writePartyCache(cacheList)

    setCustomers(prev => {
      const pIdx = prev.findIndex(c => c.customer_name === cleanName || (cleanGst && c.gst_no === cleanGst))
      if (pIdx >= 0) return prev
      return [...prev, newPartyObj]
    })

    const existsInServer = customers.some(c => {
      if (String(c.id || '').startsWith('LOCAL-')) return false
      const cName = String(c.customer_name || c.name || '').trim().toUpperCase()
      const cMobile = String(c.mobile || c.phone || '').trim()
      const cGst = String(c.gst_no || c.gst || c.party_gst || '').trim().toUpperCase()
      if (cleanGst && cGst && cGst === cleanGst) return true
      if (cleanMobile && cMobile && cMobile === cleanMobile && cName === cleanName) return true
      if (cName === cleanName) return true
      return false
    })
    if (existsInServer) return

    try {
      const payload = {
        customer_name: cleanName, party_name: cleanName, name: cleanName,
        customer_code: cleanCode, party_code: cleanCode, code: cleanCode,
        mobile: cleanMobile, phone: cleanMobile,
        address: cleanAddress, party_address: cleanAddress,
        gst_no: cleanGst, gst: cleanGst, party_gst: cleanGst
      }
      if (customerAPI.create) await customerAPI.create(payload)
      else await api.post('/customers', payload)
    } catch (err) {
      console.warn('Party auto-save skip:', err?.response?.data?.error || err.message)
    }
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (loading) return
    if (!branchCode || (!branchMode && !branchId)) { toast.error('Bilty save karne se pehle branch select karo'); return }
    if (!formData.consignor_name || !formData.consignee_name) { toast.error('Consignor और Consignee का नाम required है'); return }
    if (formData.bill_to_party === 'THIRD PARTY' && !formData.third_party_name.trim()) { toast.error('Third Party Name is required'); return }
    if (formData.bill_to_party === 'THIRD PARTY' && formData.third_party_gstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/i.test(formData.third_party_gstin.trim())) { toast.error('Enter a valid GSTIN for the Third Party'); return }
    setLoading(true)
    let submitPayload = null
    try {
      const consignorCodeFinal = String(formData.customer_code_consignor || '').trim().toUpperCase() || computeNextPartyCode(customers, [formData.customer_code_consignee])
      const consigneeCodeFinal = String(formData.customer_code_consignee || '').trim().toUpperCase() || computeNextPartyCode(customers, [consignorCodeFinal])

      const normalizedBasis = normalizeBasis(formData.basis_of_booking)
      const paymentStatus = basisToPaymentStatus(normalizedBasis) || (formData.bill_to_party === 'PAID' ? 'paid' : '')
      const effectiveBillTo = normalizedBasis === 'PAID' ? 'PAID' : String(formData.bill_to_party || '').toUpperCase()
      const billedAt = effectiveBillTo === 'CONSIGNOR'
        ? String(formData.consignor_name || '').toUpperCase()
        : effectiveBillTo === 'CONSIGNEE'
        ? String(formData.consignee_name || '').toUpperCase()
        : effectiveBillTo === 'THIRD PARTY'
        ? String(formData.third_party_name || '').toUpperCase()
        : effectiveBillTo === 'PAID'
        ? 'PAID'
        : ''

      const { from_code: _fromCode, aoc_percent: _aocPercent, ...payloadData } = formData
      const computedTotal = ['freight', 'aoc_amount', 'eov_charges', 'cover_charges', 'material_mgmt_ch', 'collection_charges', 'door_dly_charges', 'pass_cc_charges', 'enroute_charges', 'statistical_charges', 'misc_charges'].reduce((sum, field) => sum + (parseFloat(formData[field]) || 0), 0)

      const payload = {
        ...payloadData,
        ...(branchId ? { branch_id: branchId } : {}),
        ...(branchCode ? { branch_code: branchCode } : {}),
        customer_code_consignor: consignorCodeFinal,
        customer_code_consignee: consigneeCodeFinal,
        actual_weight: parseFloat(formData.actual_weight) || 0,
        charged_weight: parseFloat(formData.charged_weight) || 0,
        rate: parseFloat(formData.rate) || 0,
        distance: parseFloat(formData.distance) || 0,
        length: parseFloat(formData.length) || 0,
        width: parseFloat(formData.width) || 0,
        height: parseFloat(formData.height) || 0,
        no_of_pkgs_dimension: parseFloat(formData.no_of_pkgs_dimension) || 0,
        total_cft_cmt: parseFloat(formData.total_cft_cmt) || 0,
        no_of_packages: parseInt(formData.no_of_packages, 10) || 0,
        declared_value: parseFloat(formData.declared_value) || 0,
        insurance_amount: parseFloat(formData.insurance_amount) || 0,
        aoc_amount: parseFloat(formData.aoc_amount) || 0,
        eov_charges: parseFloat(formData.eov_charges) || 0,
        cover_charges: parseFloat(formData.cover_charges) || 0,
        material_mgmt_ch: parseFloat(formData.material_mgmt_ch) || 0,
        collection_charges: parseFloat(formData.collection_charges) || 0,
        door_dly_charges: parseFloat(formData.door_dly_charges) || 0,
        pass_cc_charges: parseFloat(formData.pass_cc_charges) || 0,
        enroute_charges: parseFloat(formData.enroute_charges) || 0,
        statistical_charges: parseFloat(formData.statistical_charges) || 0,
        misc_charges: parseFloat(formData.misc_charges) || 0,
        mr_amount: parseFloat(formData.mr_amount) || 0,
        package_type: String(formData.package_type || formData.method_of_packing || '').toUpperCase(),
        method_of_packing: String(formData.method_of_packing || formData.package_type || '').toUpperCase(),
        bill_to_party: effectiveBillTo,
        billed_at_type: effectiveBillTo,
        third_party_gstin: String(formData.third_party_gstin || '').toUpperCase(),
        third_party_gst: String(formData.third_party_gstin || '').toUpperCase(),
        billed_at: billedAt,
        vehicle_no: String(formData.vehicle_no || formData.lorry_no || '').toUpperCase(),
        lorry_no: String(formData.vehicle_no || formData.lorry_no || '').toUpperCase(),
        basis_of_booking: normalizedBasis,
        payment_status: paymentStatus,
        payment_type: normalizedBasis,
        freight: parseFloat(formData.freight) || 0,
        grand_total: computedTotal,
        amount_in_words: numberToWords(computedTotal)
      }
      for (const k of DROP_BEFORE_SAVE) delete payload[k]
      submitPayload = payload
      payload.eway_valid_upto = payload.eway_valid_upto || null
      if (mrActive) { payload.mr_active = true; payload.mr_date = payload.mr_date || null }
      else { for (const field of Object.keys(payload)) { if (field.startsWith('mr_')) delete payload[field] } }

      const savePartiesInBackground = () => {
        try {
          savePartyIfNew(formData.consignor_name, formData.consignor_mobile, formData.consignor_address, formData.consignor_gst, consignorCodeFinal).catch(() => {})
          savePartyIfNew(formData.consignee_name, formData.consignee_mobile, formData.consignee_address, formData.consignee_gst, consigneeCodeFinal).catch(() => {})
        } catch (err) {}
      }

      if (id) {
        let updateResponse = null
        let updateError = null
        const retryPayload = { ...payload }
        for (let attempt = 0; attempt < 15; attempt++) {
          try {
            updateResponse = await biltyAPI.update(id, retryPayload)
            updateError = null
            break
          } catch (err) {
            updateError = err
            const missing = missingColumnFromError(err)
            if (missing && retryPayload[missing] !== undefined) {
              console.warn('Auto-fix: dropping missing column', missing)
              delete retryPayload[missing]
              continue
            }
            break
          }
        }
        if (updateError) throw updateError
        if (updateResponse?.data?.local) {
          toast.error('Server offline hai - Edit save nahi hua. Net check karke dobara Update dabao.')
          setLoading(false)
          return
        }
        toast.success('Bilty Updated - ' + payload.lr_no)
        setLoading(false)
        savePartiesInBackground()
        navigate(branchMode ? branchPath('consignments') : '/consignments')
        return
      } else {
        if (branchMode) {
          let currentLr = payload.lr_no || ''
          let saved = null
          let lastErr = null
          for (let attempt = 0; attempt < 5; attempt++) {
            try {
              const attemptPayload = { ...payload, lr_no: currentLr }
              for (const k of DROP_BEFORE_SAVE) delete attemptPayload[k]
              let created = null
              const createPayload = { ...attemptPayload }
              for (let inner = 0; inner < 15; inner++) {
                try { created = await biltyAPI.create(createPayload); break } catch (ce) {
                  const missing = missingColumnFromError(ce)
                  if (missing && createPayload[missing] !== undefined) { delete createPayload[missing]; continue }
                  throw ce
                }
              }
              saved = created
              try { localStorage.setItem(`btc_last_bilty_${String(branchSlugValue || branchCode).toLowerCase()}`, currentLr) } catch (e) {}
              setFormData(prev => ({ ...prev, lr_no: currentLr }))
              break
            } catch (createErr) {
              lastErr = createErr
              const msg = String(createErr?.response?.data?.error || createErr?.message || '').toLowerCase()
              const suggested = createErr?.response?.data?.suggested_number
              const isDup = createErr?.response?.status === 409 || msg.includes('duplicate') || msg.includes('already') || msg.includes('exists')
              if (isDup) {
                currentLr = suggested ? String(suggested) : nextBiltyNo(currentLr)
                continue
              }
              throw createErr
            }
          }
          if (!saved) throw lastErr || new Error('Bilty save nahi hui')
          const response = saved
          if (response.data?.local) { const draft = saveLocalDraft('bilty', { ...payload, lr_no: currentLr }); toast('Saved locally, will sync when server is online', { icon: '💾', duration: 7000 }); setLoading(false); savePartiesInBackground(); navigate(branchMode ? branchPath(`bilty-print/${draft.localDraftId}`) : `/bilty-print/${draft.localDraftId}`); return }
          toast.success('Bilty Saved - ' + (response.data?.lr_no || currentLr))
          if (response.data?.warning) toast(response.data.warning, { icon: '⚠️', duration: 7000 })
          setLoading(false)
          savePartiesInBackground()
        } else {
          let response = null
          const createPayload = { ...payload }
          for (let inner = 0; inner < 15; inner++) {
            try { response = await biltyAPI.create(createPayload); break } catch (ce) {
              const missing = missingColumnFromError(ce)
              if (missing && createPayload[missing] !== undefined) { delete createPayload[missing]; continue }
              throw ce
            }
          }
          if (response.data?.local) { const draft = saveLocalDraft('bilty', payload); toast('Saved locally, will sync when server is online', { icon: '💾', duration: 7000 }); setLoading(false); savePartiesInBackground(); navigate(branchMode ? branchPath(`bilty-print/${draft.localDraftId}`) : `/bilty-print/${draft.localDraftId}`); return }
          toast.success('Bilty Saved - ' + (response.data?.lr_no || payload.lr_no))
          if (response.data?.warning) toast(response.data.warning, { icon: '⚠️', duration: 7000 })
          setLoading(false)
          savePartiesInBackground()
        }
      }
      navigate(branchMode ? branchPath('consignments') : '/consignments')
    } catch (err) {
      const errorMsg = err.response?.data?.error || `Failed to ${id ? 'update' : 'create'} bilty`
      if (err.response?.status === 409 && !branchMode) { const suggestedNumber = err.response.data?.suggested_number; toast.error(suggestedNumber ? `${errorMsg} Next number: ${suggestedNumber}` : errorMsg); return }
      if (err.response?.status === 409 && branchMode) { toast.error('Bilty save nahi hui, fir se try karo'); return }
      if (id) {
        console.error('Edit save failed:', err)
        toast.error(errorMsg)
        return
      }
      if (isDatabaseUnavailable(err)) {
        try { const draft = saveLocalDraft('bilty', submitPayload || { ...formData, lr_no: formData.lr_no }); toast('Saved locally, will sync when server is online', { icon: '💾', duration: 7000 }); navigate(branchMode ? branchPath(`bilty-print/${draft.localDraftId}`) : `/bilty-print/${draft.localDraftId}`) } catch (storageError) { console.error('Unable to store the Bilty as a local draft:', storageError); toast.error(`Unable to save Bilty: ${errorMsg}`) }
      } else { toast.error(errorMsg) }
    } finally { setLoading(false) }
  }

  const deliveryOptions = [
    { value: 'DOOR DELIVERY', label: 'DOOR DELIVERY' },
    { value: 'GODOWN DELIVERY', label: 'GODOWN DELIVERY' },
    { value: 'PICKUP', label: 'PICKUP' },
    { value: 'SELF', label: 'SELF' }
  ]
  const gstOptions = [
    { value: '', label: 'Select' },
    { value: 'CONSIGNOR', label: 'CONSIGNOR' },
    { value: 'CONSIGNEE', label: 'CONSIGNEE' },
    { value: 'THIRD PARTY', label: 'THIRD PARTY' },
    { value: 'B.T.C.', label: 'B.T.C.' }
  ]
  const billedAtOptions = [
    { value: '', label: 'Select' },
    { value: 'CONSIGNOR', label: 'CONSIGNOR' },
    { value: 'CONSIGNEE', label: 'CONSIGNEE' },
    { value: 'THIRD PARTY', label: 'THIRD PARTY' },
    { value: 'PAID', label: 'PAID' }
  ]
  const billedAtName = formData.bill_to_party === 'CONSIGNOR'
    ? formData.consignor_name
    : formData.bill_to_party === 'CONSIGNEE'
    ? formData.consignee_name
    : formData.bill_to_party === 'THIRD PARTY'
    ? formData.third_party_name
    : formData.bill_to_party === 'PAID'
    ? 'PAID'
    : ''
  const loadTypeOptions = [{ value: 'FULL LOAD', label: 'FULL LOAD' }, { value: 'PART LOAD', label: 'PART LOAD' }]
  const insuranceOptions = [{ value: 'Not Insured', label: 'NOT INSURED' }, { value: 'Insured', label: 'INSURED' }]
  const partySelectOptions = [
    { value: '', label: 'Select Party' },
    ...customers.map(c => ({
      value: c.id,
      label: `${c.customer_name || c.name}${c.customer_code ? ` (${c.customer_code})` : ''}`
    }))
  ]

  return (
    <div className="min-h-screen p-6 w-full bg-[#eef2f7]">
      {/* Autocomplete Lists for Party Names & Codes */}
      <datalist id="btc-party-names">
        {customers.map(c => (
          <option key={`n-${c.id}`} value={c.customer_name} />
        ))}
      </datalist>
      <datalist id="btc-party-codes">
        {customers.filter(c => c.customer_code).map(c => (
          <option key={`c-${c.id}`} value={c.customer_code}>{c.customer_name}</option>
        ))}
      </datalist>

      <div className="max-w-7xl mx-auto">
        <div className="flex justify-between items-center mb-6">
          <h1 className="text-3xl font-bold text-black">{id ? 'Edit Bilty (LR)' : 'Create New Bilty (LR)'}</h1>
          <button onClick={() => navigate(branchMode ? branchPath('dashboard') : '/dashboard')} className="px-4 py-2 bg-white border border-[#c2cddf] text-[#1e293b] rounded-lg hover:bg-slate-50 transition">← Back</button>
        </div>
        <form onSubmit={handleSubmit} className="eye-comfort-form bg-white border border-[#d1d9e6] shadow-sm rounded-xl p-6 space-y-6">
          <div className="border-b border-white/10 pb-6">
            <h3 className="text-xl font-bold text-white mb-4">📋 Section 1: Header Info</h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-gray-300 text-sm font-medium mb-1">LR Number / Bilty Number *</label>
                <div className="flex gap-2 items-center">
                  <input type="text" name="lr_no" value={formData.lr_no} onChange={handleChange} disabled={!isLrEditable} placeholder={numberLoading ? "Loading branch series..." : branchCode ? "Enter LR number" : "Branch select karo"} className={`w-full px-4 py-2 border rounded-lg font-bold transition-all uppercase ${isLrEditable ? 'bg-white text-black border-green-400 ring-2 ring-green-400' : 'bg-white/10 border-white/20 text-white'}`} style={isLrEditable ? { background: '#ffffff', color: '#000000' } : {}} />
                  <button type="button" disabled={!branchCode} onClick={() => setIsLrEditable(!isLrEditable)} className={`shrink-0 px-4 py-2 rounded-lg font-bold transition-all disabled:cursor-not-allowed disabled:opacity-50 ${isLrEditable ? 'bg-red-500 hover:bg-red-600 text-white' : 'bg-green-500 hover:bg-green-600 text-white'}`}>{isLrEditable ? '🔒 Lock' : '✏️ Edit'}</button>
                </div>
                <p className="mt-1 text-xs text-blue-600">Ye series {[formData.branch_code || branchCode, branchName].filter(Boolean).join(' - ') || 'selected'} branch ka hai. Duplicate check sirf isi branch me hota hai.</p>
                {!isLrEditable && <p className="mt-1 text-xs text-gray-400">Auto generated hai. Change karna hai to Edit dabao.</p>}
                {isLrEditable && <p className="mt-1 text-xs text-green-600">✓ Apni branch series ka number enter kar sakte ho</p>}
                {branchMode && formData.lr_no && <p className="mt-1 text-xs font-bold text-green-700">✅ Agla Bilty No apne aap: {formData.lr_no} - Serial se chalega</p>}
              </div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">LR Date *</label><input type="date" name="lr_date" value={formData.lr_date} onChange={handleChange} required className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              {branchMode ? (
                <div><label className="block text-gray-300 text-sm font-medium mb-1">Branch *</label><input value={branchCode} readOnly required aria-readonly="true" className="w-full rounded-lg border border-white/10 bg-white/10 px-4 py-2 font-semibold text-white uppercase" /></div>
              ) : (
                <div><CreatableBranchSelect label="Branch" value={formData.branch_code} onChange={(branch) => handleBranchSelect('branch', branch)} loadFromApi allowCreate={false} required /></div>
              )}
              <div><label className="block text-gray-300 text-sm font-medium mb-1">From Name / Origin *</label><input type="text" name="from_name" value={formData.from_name} onChange={handleChange} required className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div>
              <div><CreatableBranchSelect label="To Code" value={formData.to_code} onChange={(branch) => handleBranchSelect('to', branch)} required /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">To Name *</label><input type="text" name="to_name" value={formData.to_name} onChange={handleChange} required className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div>
              <div><CustomSelect label="Delivery Type" name="delivery_type" value={formData.delivery_type} onChange={handleChange} options={deliveryOptions} required /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Unloading Party Mobile</label><input type="text" name="unloading_party_mobile" value={formData.unloading_party_mobile} onChange={handleChange} className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div className="md:col-span-2"><label className="block text-gray-300 text-sm font-medium mb-1">Delivery Godown Address</label><input type="text" name="delivery_godown_address" value={formData.delivery_godown_address} onChange={handleChange} className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div>
              <div className="md:col-span-3"><label className="block text-gray-300 text-sm font-medium mb-1">Pickup Address</label><input type="text" name="pickup_address" value={formData.pickup_address} onChange={handleChange} className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div>
            </div>
          </div>

          <div className="border-b border-white/10 pb-6">
            <h3 className="text-xl font-bold text-white mb-4"> Section 2: Consignor (भेजने वाला)</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4"><div><CustomSelect label="Select Party" name="consignor_select" value="" onChange={(e) => handleCustomerSelect('consignor', e.target.value)} options={partySelectOptions} searchable /></div></div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Consignor Name *</label><input type="text" name="consignor_name" list="btc-party-names" value={formData.consignor_name} onChange={handleChange} onBlur={() => handlePartyBlur('consignor')} required className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Consignor Mobile *</label><input type="text" name="consignor_mobile" value={formData.consignor_mobile} onChange={handleChange} required className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div className="md:col-span-2"><label className="block text-gray-300 text-sm font-medium mb-1">Consignor Address *</label><textarea name="consignor_address" value={formData.consignor_address} onChange={handleChange} required rows="2" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Consignor GST</label><input type="text" name="consignor_gst" value={formData.consignor_gst} onChange={handleChange} className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Customer Code (Auto / Type Code)</label><input type="text" name="customer_code_consignor" list="btc-party-codes" value={formData.customer_code_consignor} onChange={handleChange} placeholder="Auto-generate ya Code type karein" className="w-full px-4 py-2 bg-white/10 border border-white/10 rounded-lg text-white uppercase font-bold" /></div>
            </div>
          </div>

          <div className="border-b border-white/10 pb-6">
            <h3 className="text-xl font-bold text-white mb-4"> Section 3: Consignee (लेने वाला)</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4"><div><CustomSelect label="Select Party" name="consignee_select" value="" onChange={(e) => handleCustomerSelect('consignee', e.target.value)} options={partySelectOptions} searchable /></div></div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Consignee Name *</label><input type="text" name="consignee_name" list="btc-party-names" value={formData.consignee_name} onChange={handleChange} onBlur={() => handlePartyBlur('consignee')} required className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Consignee Mobile *</label><input type="text" name="consignee_mobile" value={formData.consignee_mobile} onChange={handleChange} required className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div className="md:col-span-2"><label className="block text-gray-300 text-sm font-medium mb-1">Consignee Address *</label><textarea name="consignee_address" value={formData.consignee_address} onChange={handleChange} required rows="2" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Consignee GST</label><input type="text" name="consignee_gst" value={formData.consignee_gst} onChange={handleChange} className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Customer Code (Auto / Type Code)</label><input type="text" name="customer_code_consignee" list="btc-party-codes" value={formData.customer_code_consignee} onChange={handleChange} placeholder="Auto-generate ya Code type karein" className="w-full px-4 py-2 bg-white/10 border border-white/10 rounded-lg text-white uppercase font-bold" /></div>
            </div>
          </div>

          <div className="border-b border-white/10 pb-6">
            <h3 className="text-xl font-bold text-white mb-4">📄 Section 4: Invoice Details</h3>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Invoice No</label><input type="text" name="invoice_no" value={formData.invoice_no} onChange={handleChange} className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Invoice Date</label><input type="date" name="invoice_date" value={formData.invoice_date} onChange={handleChange} className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Purchase Order No</label><input type="text" name="po_no" value={formData.po_no} onChange={handleChange} className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">PO Date</label><input type="date" name="po_date" value={formData.po_date} onChange={handleChange} className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
            </div>
          </div>

          <div className="border-b border-white/10 pb-6">
            <h3 className="text-xl font-bold text-white mb-4"> Section 5: Vehicle & Driver</h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Lorry No (Vehicle No)</label><input type="text" name="vehicle_no" value={formData.vehicle_no} onChange={handleChange} className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Driver Name</label><input type="text" name="driver_name" value={formData.driver_name} onChange={handleChange} className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Driver Mobile</label><input type="text" name="driver_mobile" value={formData.driver_mobile} onChange={handleChange} className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
            </div>
          </div>

          <div className="border-b border-white/10 pb-6">
            <h3 className="text-xl font-bold text-white mb-4">🛡️ Section 6: Insurance</h3>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <div><CustomSelect label="Insurance Status" name="insurance_status" value={formData.insurance_status} onChange={handleChange} options={insuranceOptions} /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Insurance Company</label><input type="text" name="insurance_company" value={formData.insurance_company} onChange={handleChange} className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Policy No</label><input type="text" name="insurance_policy_no" value={formData.insurance_policy_no} onChange={handleChange} className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Insurance Date</label><input type="date" name="insurance_date" value={formData.insurance_date} onChange={handleChange} className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Insurance Amount (₹)</label><input type="number" name="insurance_amount" value={formData.insurance_amount} onFocus={handleNumericFocus} onChange={handleChange} placeholder="0" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
            </div>
          </div>

          <div className="border-b border-white/10 pb-6">
            <h3 className="text-xl font-bold text-white mb-4">📦 Section 7: Package Details</h3>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <div><label className="block text-gray-300 text-sm font-medium mb-1">No of Packages *</label><input type="number" name="no_of_packages" value={formData.no_of_packages} onFocus={handleNumericFocus} onChange={handleChange} placeholder="0" required className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Method of Packing</label><input type="text" name="method_of_packing" value={formData.method_of_packing} onChange={handleChange} className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">HSN Code</label><input type="text" name="hsn_code" value={formData.hsn_code} onChange={handleChange} className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Distance (Kms)</label><input type="number" name="distance" value={formData.distance} onFocus={handleNumericFocus} onChange={handleChange} placeholder="0" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div className="md:col-span-2"><label className="block text-gray-300 text-sm font-medium mb-1">Description (Said to Contain) *</label><textarea name="description" value={formData.description} onChange={handleChange} required rows="2" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Actual Weight (Kg) *</label><input type="number" name="actual_weight" value={formData.actual_weight} onFocus={handleNumericFocus} onChange={handleChange} placeholder="0" required className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Charged Weight (Kg) *</label><input type="number" name="charged_weight" value={formData.charged_weight} onFocus={handleNumericFocus} onChange={handleChange} placeholder="0" required className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Rate *</label><input type="number" name="rate" value={formData.rate} onFocus={handleNumericFocus} onChange={handleChange} placeholder="0" required className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
            </div>
          </div>

          <div className="border-b border-white/10 pb-6">
            <h3 className="text-xl font-bold text-white mb-4">📐 Section 8: Dimensions</h3>
            <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Length</label><input type="number" name="length" value={formData.length} onFocus={handleNumericFocus} onChange={handleChange} placeholder="0" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Width</label><input type="number" name="width" value={formData.width} onFocus={handleNumericFocus} onChange={handleChange} placeholder="0" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Height</label><input type="number" name="height" value={formData.height} onFocus={handleNumericFocus} onChange={handleChange} placeholder="0" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">No of Pkgs (dimension)</label><input type="number" name="no_of_pkgs_dimension" value={formData.no_of_pkgs_dimension} onFocus={handleNumericFocus} onChange={handleChange} placeholder="0" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Total CFT/CMT (Auto)</label><input type="number" value={formData.total_cft_cmt} readOnly placeholder="0" className="w-full px-4 py-2 bg-white/10 border border-white/10 rounded-lg text-white font-bold" /></div>
            </div>
          </div>

          <div className="border-b border-white/10 pb-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xl font-bold text-white">🏷️ Section 9: Private Marks / MR</h3>
              <label className="flex items-center gap-2 text-white font-bold"><input type="checkbox" checked={mrActive} onChange={(e) => setMrActive(e.target.checked)} />Enable MR</label>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
              <div className="md:col-span-2"><label className="block text-gray-300 text-sm font-medium mb-1">Private Marks</label><textarea name="private_marks" value={formData.private_marks} onChange={handleChange} rows="2" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div>
              {mrActive && (<><div><label className="block text-gray-300 text-sm font-medium mb-1">M.R. No</label><input type="text" name="mr_no" value={formData.mr_no} onChange={handleChange} className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div><div><label className="block text-gray-300 text-sm font-medium mb-1">M.R. Date</label><input type="date" name="mr_date" value={formData.mr_date} onChange={handleChange} className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div><div><label className="block text-gray-300 text-sm font-medium mb-1">M.R. Amount</label><input type="number" name="mr_amount" value={formData.mr_amount} onFocus={handleNumericFocus} onChange={handleChange} placeholder="0" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div></>)}
              <div><CustomSelect label="Load Type" name="load_type" value={formData.load_type} onChange={handleChange} options={loadTypeOptions} /></div>
            </div>
          </div>

          <div className="border-b border-white/10 pb-6">
            <h3 className="text-xl font-bold text-white mb-4">💰 Section 10: Charges (Auto + Manual) - FULL</h3>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div><label className="block text-gray-300 text-sm font-medium mb-1">FREIGHT (Editable)</label><input type="number" name="freight" value={formData.freight} onFocus={handleNumericFocus} onChange={handleChange} placeholder="0" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">A.O.C. %</label><input type="number" name="aoc_amount" value={formData.aoc_amount} onFocus={handleNumericFocus} onChange={handleChange} placeholder="0" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">EOV Charges</label><input type="number" name="eov_charges" value={formData.eov_charges} onFocus={handleNumericFocus} onChange={handleChange} placeholder="0" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Cover Charges</label><input type="number" name="cover_charges" value={formData.cover_charges} onFocus={handleNumericFocus} onChange={handleChange} placeholder="0" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Material Mgmt Ch</label><input type="number" name="material_mgmt_ch" value={formData.material_mgmt_ch} onFocus={handleNumericFocus} onChange={handleChange} placeholder="0" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Collection Charges</label><input type="number" name="collection_charges" value={formData.collection_charges} onFocus={handleNumericFocus} onChange={handleChange} placeholder="0" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Door Dly Charges</label><input type="number" name="door_dly_charges" value={formData.door_dly_charges} onFocus={handleNumericFocus} onChange={handleChange} placeholder="0" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">With Pass/CC Attach Ch.</label><input type="number" name="pass_cc_charges" value={formData.pass_cc_charges} onFocus={handleNumericFocus} onChange={handleChange} placeholder="0" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Enroute Charges</label><input type="number" name="enroute_charges" value={formData.enroute_charges} onFocus={handleNumericFocus} onChange={handleChange} placeholder="0" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Statistical Charges</label><input type="number" name="statistical_charges" value={formData.statistical_charges} onFocus={handleNumericFocus} onChange={handleChange} placeholder="0" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Misc. Charges</label><input type="number" name="misc_charges" value={formData.misc_charges} onFocus={handleNumericFocus} onChange={handleChange} placeholder="0" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
            </div>
            <div className="mt-4 text-right"><span className="text-gray-300 text-lg">Grand Total: </span><span className="text-3xl font-bold text-green-400">{formatINR(formData.grand_total)}</span></div>
          </div>

          <div className="border-b border-white/10 pb-6">
            <h3 className="text-xl font-bold text-white mb-4">📋 Section 11: E-Way Bill</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div><label className="block text-gray-300 text-sm font-medium mb-1">E-Way Bill No</label><input type="text" name="eway_bill_no" value={formData.eway_bill_no} onChange={handleChange} className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Valid Upto</label><input type="date" name="eway_valid_upto" value={formData.eway_valid_upto} onChange={handleChange} className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
            </div>
          </div>

          <div className="border-b border-white/10 pb-6">
            <h3 className="text-xl font-bold text-white mb-4">💵 Section 12: Booking Details - BILL TO PARTY FIXED</h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Declared Value of Goods</label><input type="number" name="declared_value" value={formData.declared_value} onFocus={handleNumericFocus} onChange={handleChange} placeholder="0" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white" /></div>
              <div><CustomSelect label="Basis of Booking" name="basis_of_booking" value={formData.basis_of_booking} onChange={handleBasisChange} options={BASIS_OPTIONS} /></div>
              <div><CustomSelect label="Billed at with M/s" name="bill_to_party" value={formData.bill_to_party} onChange={(e) => setFormData(prev => ({ ...prev, bill_to_party: e.target.value, billed_at_type: e.target.value, gst_through: e.target.value }))} options={billedAtOptions} /></div>
              <div><label className="block text-gray-300 text-sm font-medium mb-1">Company Name (Auto from Bill To)</label><input type="text" value={billedAtName} readOnly placeholder="Bill To Party select karo" className="w-full px-4 py-2 bg-white/10 border border-white/10 rounded-lg text-white font-bold uppercase" /></div>
              <div className="md:col-span-2"><CustomSelect label="GST Through" name="gst_through" value={formData.gst_through} onChange={(e) => setFormData(prev => ({ ...prev, gst_through: e.target.value, billed_at_type: e.target.value === 'B.T.C.' ? '' : e.target.value, bill_to_party: e.target.value === 'B.T.C.' ? '' : e.target.value }))} options={gstOptions} /></div>
              {formData.bill_to_party === 'THIRD PARTY' && (
                <>
                  <div><label className="block text-gray-300 text-sm font-medium mb-1">Third Party Name *</label><input type="text" name="third_party_name" value={formData.third_party_name} onChange={handleChange} required className="w-full px-4 py-2 bg-white/5 border border-green-400 rounded-lg text-white ring-1 ring-green-400 uppercase" placeholder="Third Party ka naam likho" /></div>
                  <div><label className="block text-gray-300 text-sm font-medium mb-1">Third Party GSTIN</label><input type="text" name="third_party_gstin" value={formData.third_party_gstin} onChange={handleChange} pattern="[0-9]{2}[A-Za-z]{5}[0-9]{4}[A-Za-z][A-Za-z0-9]Z[A-Za-z0-9]" title="Enter valid GSTIN" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div>
                  <div className="md:col-span-3"><label className="block text-gray-300 text-sm font-medium mb-1">Third Party Address</label><textarea name="third_party_address" value={formData.third_party_address} onChange={handleChange} rows="2" className="w-full px-4 py-2 bg-white/5 border border-white/10 rounded-lg text-white uppercase" /></div>
                </>
              )}
              <div className="md:col-span-3"><label className="block text-gray-300 text-sm font-medium mb-1">Amount in Words (Auto)</label><input type="text" value={formData.amount_in_words} readOnly className="w-full px-4 py-2 bg-white/10 border border-white/10 rounded-lg text-white font-bold italic" /></div>
            </div>
          </div>

          <div className="flex justify-end gap-4 pt-6">
            <button type="button" onClick={() => navigate(branchMode ? branchPath('consignments') : '/dashboard')} className="px-6 py-2 bg-white border border-[#c2cddf] text-[#1e293b] rounded-lg hover:bg-slate-50 transition">Cancel</button>
            <button type="submit" disabled={loading} className="px-8 py-3 bg-gradient-to-r from-red-500 to-red-600 text-white rounded-lg hover:from-red-600 hover:to-red-700 transition font-bold text-lg disabled:opacity-50">{loading ? (id ? 'Updating...' : 'Saving...') : id ? 'Update Bilty' : `Save Bilty${formData.lr_no ? ` ${formData.lr_no}` : ''}`}</button>
          </div>
        </form>
      </div>
    </div>
  )
}
