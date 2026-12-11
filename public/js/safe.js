(function(root) {
  const helpers = {
    escapeHtml(value) {
      return String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
    },
    csvCell(value) {
      if(typeof value === 'number' && Number.isFinite(value)) return String(value);
      let text=String(value ?? '');
      if(/^[\s]*[=+\-@\t\r\n]/.test(text)) text="'"+text;
      return '"'+text.replace(/"/g,'""')+'"';
    },
    dateKey(value = new Date()) {
      if(typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
      const date=new Date(value);
      if(Number.isNaN(date.getTime())) return '';
      return new Intl.DateTimeFormat('en-CA',{timeZone:'America/Bogota',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
    },
    parseMoney(val) {
      if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
      const s = String(val ?? '').trim();
      if (!s) return 0;
      const cleaned = s.replace(/[^\d.,-]/g, '');
      if (!cleaned) return 0;
      const normalized = cleaned.includes(',')
        ? cleaned.replace(/\./g, '').replace(',', '.')
        : (/\.\d{3,}/.test(cleaned) || (cleaned.match(/\./g) || []).length > 1
            ? cleaned.replace(/\./g, '')
            : cleaned);
      const n = Number(normalized);
      return Number.isFinite(n) ? n : 0;
    },
    formatMoneyInput(val) {
      if (val === '' || val === null || val === undefined) return '';
      const raw = String(val);
      const digits = raw.replace(/\D/g, '');
      if (!digits) return '';
      return Number(digits).toLocaleString('es-CO');
    },
    moneyValue(target, fallback = 0) {
      const el = typeof target === 'string' && typeof document !== 'undefined' ? document.getElementById(target) : target;
      if (!el) return fallback;
      const raw = String(el.value ?? '').trim();
      if (!raw) return fallback;
      if (el.dataset?.moneyInput === '1') {
        const clean = raw.replace(/\./g, '').replace(',', '.').replace(/[^\d.-]/g, '');
        const n = Number(clean);
        return Number.isFinite(n) ? n : fallback;
      }
      return helpers.parseMoney(raw);
    },
    setMoneyValue(target, val, { emptyIfZero = false } = {}) {
      const el = typeof target === 'string' && typeof document !== 'undefined' ? document.getElementById(target) : target;
      if (!el) return;
      if (val === '' || val === null || val === undefined) {
        el.value = '';
        return;
      }
      const num = Math.round(helpers.parseMoney(val));
      if (emptyIfZero && num === 0) {
        el.value = '';
        return;
      }
      el.value = num === 0 ? '0' : helpers.formatMoneyInput(num);
    },
    initMoneyInputs(doc = (typeof document !== 'undefined' ? document : null)) {
      if (!doc || doc._aureaMoneyBound) return;
      doc._aureaMoneyBound = true;
      doc.addEventListener('input', e => {
        const target = e.target;
        if (!target || target.tagName !== 'INPUT' || target.dataset?.moneyInput !== '1') return;
        const oldVal = String(target.value || '');
        const selStart = typeof target.selectionStart === 'number' ? target.selectionStart : oldVal.length;
        const digitsBefore = oldVal.slice(0, selStart).replace(/\D/g, '').length;
        const formatted = helpers.formatMoneyInput(oldVal);
        if (formatted !== oldVal) {
          target.value = formatted;
          if (typeof target.setSelectionRange === 'function') {
            let pos = 0;
            let seenDigits = 0;
            while (pos < formatted.length && seenDigits < digitsBefore) {
              if (/\d/.test(formatted[pos])) seenDigits++;
              pos++;
            }
            target.setSelectionRange(pos, pos);
          }
        }
      }, true);
    }
  };
  if(typeof module!=='undefined' && module.exports) module.exports=helpers;
  else root.AureaSafe=helpers;
})(typeof window!=='undefined'?window:globalThis);
