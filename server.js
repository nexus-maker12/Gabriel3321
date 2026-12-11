require('dotenv').config();
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { connectDB, isMongoConnected, fetchStateFromMongo, models } = require('./config/db');

const { AsyncLocalStorage } = require('node:async_hooks');
const domain = require('./lib/domain');
const security = require('./lib/security');
const { hashPassword, verifyPassword, tokenHash } = security;
const requestState = new AsyncLocalStorage();
const asyncRoute = handler => (req,res,next) => {
  const scope=requestState.getStore();
  if(scope) scope.pending++;
  return Promise.resolve().then(()=>handler(req,res,next)).catch(next).finally(()=>{
    if(scope) {scope.pending--;scope.releaseIfReady();}
  });
};
const app = express();
const PORT = process.env.PORT || 3500;
const isVercel = Boolean(process.env.VERCEL);
const ORIGINAL_DB_PATH = path.join(__dirname, 'data', 'database.json');
const DB_PATH = process.env.AUREA_DATA_FILE ? path.resolve(process.env.AUREA_DATA_FILE) : (isVercel ? path.join('/tmp', 'database.json') : ORIGINAL_DB_PATH);

if (isVercel && !process.env.AUREA_DATA_FILE) {
  try {
    if (!fs.existsSync(DB_PATH) && fs.existsSync(ORIGINAL_DB_PATH)) {
      fs.copyFileSync(ORIGINAL_DB_PATH, DB_PATH);
    }
  } catch (err) {
    console.warn('Vercel DB copy warning:', err.message);
  }
}

app.disable('x-powered-by');
app.use(cors({ origin: false }));
app.use((req,res,next) => {
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','same-origin');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'none'; object-src 'none'; base-uri 'self'");
  if(req.path.startsWith('/api/')) res.setHeader('Cache-Control','no-store');
  next();
});
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Middleware to ensure Vercel rewrites preserve original request URL & query params
app.use((req, res, next) => {
  const matched = req.headers['x-matched-path'] || req.headers['x-now-route-matches'] || req.headers['x-vercel-matched-path'] || req.headers['x-forwarded-url'];
  if (req.url.startsWith('/api/index.js') || req.url.startsWith('/api/[...all]') || req.url === '/api') {
    const qIndex = req.url.indexOf('?');
    const queryString = qIndex !== -1 ? req.url.substring(qIndex) : '';
    if (matched && matched.startsWith('/api') && !matched.startsWith('/api/index') && !matched.startsWith('/api/[...all]')) {
      req.url = matched + queryString;
    } else if (req.query && req.query.all) {
      const subpath = Array.isArray(req.query.all) ? req.query.all.join('/') : req.query.all;
      req.url = '/api/' + subpath + queryString;
    }
  }
  next();
});

const DEFAULT_ROLES = {
  superadmin: {
    id: 'superadmin',
    name: 'Super Administrador (Dueño)',
    badge: '👑 Super Admin',
    color: '#d4af37',
    description: 'Control absoluto e irrevocable de todo el sistema, finanzas, bóveda, usuarios y permisos',
    isProtected: true,
    permissions: {
      dashboard: { canView: true, canEdit: true, canDelete: true, canExport: true },
      puro: { canView: true, canEdit: true, canDelete: true, canExport: true },
      inventario: { canView: true, canEdit: true, canDelete: true, canExport: true },
      despacho: { canView: true, canEdit: true, canDelete: true, canExport: true },
      joyerias: { canView: true, canEdit: true, canDelete: true, canExport: true },
      'cartera-clientes': { canView: true, canEdit: true, canDelete: true, canExport: true },
      proveedores: { canView: true, canEdit: true, canDelete: true, canExport: true },
      cxc: { canView: true, canEdit: true, canDelete: true, canExport: true },
      cxp: { canView: true, canEdit: true, canDelete: true, canExport: true },
      remisiones: { canView: true, canEdit: true, canDelete: true, canExport: true },
      'metodos-pago': { canView: true, canEdit: true, canDelete: true, canExport: true },
      'cuadre-caja': { canView: true, canEdit: true, canDelete: true, canExport: true },
      'balance-general': { canView: true, canEdit: true, canDelete: true, canExport: true },
      'gastos-operativos': { canView: true, canEdit: true, canDelete: true, canExport: true },
      usuarios: { canView: true, canEdit: true, canDelete: true, canExport: true }
    }
  },
  admin: {
    id: 'admin',
    name: 'Administrador General',
    badge: '⭐ Administrador',
    color: '#38bdf8',
    description: 'Gestión operacional y financiera completa de la empresa mayorista',
    isProtected: false,
    permissions: {
      dashboard: { canView: true, canEdit: true, canDelete: true, canExport: true },
      puro: { canView: true, canEdit: true, canDelete: false, canExport: true },
      inventario: { canView: true, canEdit: true, canDelete: true, canExport: true },
      despacho: { canView: true, canEdit: true, canDelete: true, canExport: true },
      joyerias: { canView: true, canEdit: true, canDelete: true, canExport: true },
      'cartera-clientes': { canView: true, canEdit: true, canDelete: false, canExport: true },
      proveedores: { canView: true, canEdit: true, canDelete: true, canExport: true },
      cxc: { canView: true, canEdit: true, canDelete: false, canExport: true },
      cxp: { canView: true, canEdit: true, canDelete: false, canExport: true },
      remisiones: { canView: true, canEdit: true, canDelete: false, canExport: true },
      'metodos-pago': { canView: true, canEdit: true, canDelete: false, canExport: true },
      'cuadre-caja': { canView: true, canEdit: true, canDelete: false, canExport: true },
      'balance-general': { canView: true, canEdit: false, canDelete: false, canExport: true },
      'gastos-operativos': { canView: true, canEdit: true, canDelete: true, canExport: true },
      usuarios: { canView: true, canEdit: true, canDelete: false, canExport: true }
    }
  },
  boveda: {
    id: 'boveda',
    name: 'Jefe de Bóveda & Joyería',
    badge: '💎 Jefe de Bóveda',
    color: '#fbbf24',
    description: 'Custodia de metales, ingreso de prendas, pesaje de balanza y entrega a talleres',
    isProtected: false,
    permissions: {
      dashboard: { canView: true, canEdit: false, canDelete: false, canExport: true },
      puro: { canView: true, canEdit: true, canDelete: false, canExport: true },
      inventario: { canView: true, canEdit: true, canDelete: false, canExport: true },
      despacho: { canView: true, canEdit: true, canDelete: false, canExport: true },
      joyerias: { canView: true, canEdit: false, canDelete: false, canExport: false },
      'cartera-clientes': { canView: false, canEdit: false, canDelete: false, canExport: false },
      proveedores: { canView: true, canEdit: true, canDelete: false, canExport: true },
      cxc: { canView: false, canEdit: false, canDelete: false, canExport: false },
      cxp: { canView: true, canEdit: true, canDelete: false, canExport: true },
      remisiones: { canView: true, canEdit: false, canDelete: false, canExport: true },
      'metodos-pago': { canView: false, canEdit: false, canDelete: false, canExport: false },
      'cuadre-caja': { canView: false, canEdit: false, canDelete: false, canExport: false },
      'balance-general': { canView: false, canEdit: false, canDelete: false, canExport: false },
      'gastos-operativos': { canView: false, canEdit: false, canDelete: false, canExport: false },
      usuarios: { canView: false, canEdit: false, canDelete: false, canExport: false }
    }
  },
  comercial: {
    id: 'comercial',
    name: 'Asesor Comercial / Ventas',
    badge: '💼 Comercial',
    color: '#34d399',
    description: 'Atención a joyerías, despacho en balanza, catálogo de piezas y remisiones',
    isProtected: false,
    permissions: {
      dashboard: { canView: true, canEdit: false, canDelete: false, canExport: false },
      puro: { canView: false, canEdit: false, canDelete: false, canExport: false },
      inventario: { canView: true, canEdit: false, canDelete: false, canExport: false },
      despacho: { canView: true, canEdit: true, canDelete: false, canExport: true },
      joyerias: { canView: true, canEdit: true, canDelete: false, canExport: false },
      'cartera-clientes': { canView: true, canEdit: false, canDelete: false, canExport: true },
      proveedores: { canView: false, canEdit: false, canDelete: false, canExport: false },
      cxc: { canView: true, canEdit: false, canDelete: false, canExport: false },
      cxp: { canView: false, canEdit: false, canDelete: false, canExport: false },
      remisiones: { canView: true, canEdit: false, canDelete: false, canExport: true },
      'metodos-pago': { canView: false, canEdit: false, canDelete: false, canExport: false },
      'cuadre-caja': { canView: false, canEdit: false, canDelete: false, canExport: false },
      'balance-general': { canView: false, canEdit: false, canDelete: false, canExport: false },
      'gastos-operativos': { canView: false, canEdit: false, canDelete: false, canExport: false },
      usuarios: { canView: false, canEdit: false, canDelete: false, canExport: false }
    }
  },
  cajero: {
    id: 'cajero',
    name: 'Caja & Facturación',
    badge: '💵 Caja & Facturación',
    color: '#06b6d4',
    description: 'Cobros, abonos de joyerías, retal de oro, métodos de pago y arqueo de caja',
    isProtected: false,
    permissions: {
      dashboard: { canView: true, canEdit: false, canDelete: false, canExport: false },
      puro: { canView: false, canEdit: false, canDelete: false, canExport: false },
      inventario: { canView: false, canEdit: false, canDelete: false, canExport: false },
      despacho: { canView: false, canEdit: false, canDelete: false, canExport: false },
      joyerias: { canView: true, canEdit: false, canDelete: false, canExport: false },
      'cartera-clientes': { canView: true, canEdit: true, canDelete: false, canExport: true },
      proveedores: { canView: false, canEdit: false, canDelete: false, canExport: false },
      cxc: { canView: true, canEdit: true, canDelete: false, canExport: true },
      cxp: { canView: false, canEdit: false, canDelete: false, canExport: false },
      remisiones: { canView: true, canEdit: true, canDelete: false, canExport: true },
      'metodos-pago': { canView: true, canEdit: true, canDelete: false, canExport: false },
      'cuadre-caja': { canView: true, canEdit: true, canDelete: false, canExport: true },
      'balance-general': { canView: false, canEdit: false, canDelete: false, canExport: false },
      'gastos-operativos': { canView: true, canEdit: true, canDelete: false, canExport: true },
      usuarios: { canView: false, canEdit: false, canDelete: false, canExport: false }
    }
  },
  auditor: {
    id: 'auditor',
    name: 'Auditor Contable & Fiscal',
    badge: '⚖️ Auditor NIIF',
    color: '#a855f7',
    description: 'Revisoría fiscal, balance general, auditoría de arqueos y gastos operativos (Solo Lectura)',
    isProtected: false,
    permissions: {
      dashboard: { canView: true, canEdit: false, canDelete: false, canExport: true },
      puro: { canView: true, canEdit: false, canDelete: false, canExport: true },
      inventario: { canView: true, canEdit: false, canDelete: false, canExport: true },
      despacho: { canView: false, canEdit: false, canDelete: false, canExport: false },
      joyerias: { canView: true, canEdit: false, canDelete: false, canExport: true },
      'cartera-clientes': { canView: true, canEdit: false, canDelete: false, canExport: true },
      proveedores: { canView: true, canEdit: false, canDelete: false, canExport: true },
      cxc: { canView: true, canEdit: false, canDelete: false, canExport: true },
      cxp: { canView: true, canEdit: false, canDelete: false, canExport: true },
      remisiones: { canView: true, canEdit: false, canDelete: false, canExport: true },
      'metodos-pago': { canView: true, canEdit: false, canDelete: false, canExport: true },
      'cuadre-caja': { canView: true, canEdit: false, canDelete: false, canExport: true },
      'balance-general': { canView: true, canEdit: false, canDelete: false, canExport: true },
      'gastos-operativos': { canView: true, canEdit: false, canDelete: false, canExport: true },
      usuarios: { canView: false, canEdit: false, canDelete: false, canExport: false }
    }
  }
};

const activeSessions = new Map();
function createAuthToken() { return crypto.randomBytes(32).toString('base64url'); }
function verifyAuthToken(token) {
  if (typeof token !== 'string' || token.length > 200) return null;
  const session = (readDB().sessions || []).find(session => session.id === tokenHash(token));
  return session && session.expiresAt > Date.now() ? {userId:session.userId} : null;
}

const DEFAULT_SUBCATEGORIES = [
  { id: 'subcat-cadenas', name: 'Cadenas', label: 'Cadenas', description: '' },
  { id: 'subcat-pulseras', name: 'Pulseras', label: 'Pulseras & Manillas', description: '' },
  { id: 'subcat-anillos', name: 'Anillos', label: 'Anillos & Sellos', description: '' },
  { id: 'subcat-dijes', name: 'Dijes', label: 'Dijes & Medallas', description: '' },
  { id: 'subcat-aretes', name: 'Aretes', label: 'Candongas & Aretes', description: '' },
  { id: 'subcat-gargantillas', name: 'Gargantillas', label: 'Gargantillas', description: '' }
];

function ensureSubcategories(db) {
  if (!Array.isArray(db.subcategories) || db.subcategories.length === 0) {
    db.subcategories = DEFAULT_SUBCATEGORIES.map(s => ({ ...s }));
  }
  const seen = new Set(db.subcategories.map(s => String(s.name || '').trim().toLowerCase()).filter(Boolean));
  (db.items || []).forEach(it => {
    const sub = typeof it.subcategory === 'string' ? it.subcategory.trim() : '';
    if (sub && !seen.has(sub.toLowerCase())) {
      seen.add(sub.toLowerCase());
      db.subcategories.push({
        id: 'subcat-' + slugifyCategory(sub),
        name: sub,
        label: sub,
        description: ''
      });
    }
  });
  return db.subcategories;
}

function ensureDBShape(db) {
  if (!db || typeof db !== 'object') db = {};
  if (!db.rates || typeof db.rates !== 'object') db.rates = {};
  if (!db.puro24k || typeof db.puro24k !== 'object') db.puro24k = { stockGrams: 0, purchases: [], deliveries: [] };
  if (!Array.isArray(db.puro24k.purchases)) db.puro24k.purchases = [];
  if (!Array.isArray(db.puro24k.deliveries)) db.puro24k.deliveries = [];
  if (!Array.isArray(db.items)) db.items = [];
  if (!Array.isArray(db.clients)) db.clients = [];
  if (!Array.isArray(db.suppliers)) db.suppliers = [];
  if (!Array.isArray(db.orders)) db.orders = [];
  if (!Array.isArray(db.payments)) db.payments = [];
  if (!Array.isArray(db.categories)) db.categories = [];
  ensureSubcategories(db);
  if (!Array.isArray(db.paymentMethods)) db.paymentMethods = [];
  if (!Array.isArray(db.cashMovements)) db.cashMovements = [];
  if (!Array.isArray(db.users)) db.users = [];
  if (!db.roles || typeof db.roles !== 'object') db.roles = JSON.parse(JSON.stringify(DEFAULT_ROLES));
  if (!Array.isArray(db.sessions)) db.sessions = [];
  initAuth(db);
  return db;
}

function initAuth(db) {
  let modified = false;
  if (!db.roles || typeof db.roles !== 'object') {
    db.roles = JSON.parse(JSON.stringify(DEFAULT_ROLES));
    modified = true;
  } else {
    Object.keys(DEFAULT_ROLES).forEach(rKey => {
      if (!db.roles[rKey]) {
        db.roles[rKey] = JSON.parse(JSON.stringify(DEFAULT_ROLES[rKey]));
        modified = true;
      }
    });
  }

  if (!Array.isArray(db.users)) {
    db.users = [];
    modified = true;
  }

  let superadmin = db.users.find(u => u.role === 'superadmin' || u.username === 'superadmin' || u.username === 'admin');
  if (!superadmin) {
    const initialPassword = process.env.INITIAL_ADMIN_PASSWORD;
    if (!initialPassword || initialPassword.length < 8) domain.fail('Configura INITIAL_ADMIN_PASSWORD (mínimo 8 caracteres) para crear la primera cuenta.',503);
    const { hash, salt } = hashPassword(initialPassword);
    superadmin = {
      id: 'usr-superadmin',
      name: 'Super Administrador (Dueño)',
      username: 'superadmin',
      email: 'admin@nexusjoyas.com',
      role: 'superadmin',
      passwordHash: hash,
      salt: salt,
      status: 'activo',
      phone: '+57 300 000 0000',
      createdAt: new Date().toISOString(),
      lastLogin: null
    };
    db.users.unshift(superadmin);
    modified = true;
  }

  return modified;
}

// Serialize requests inside this process; handlers mutate an isolated snapshot.
let requestQueue = Promise.resolve();
const loginAttempts = new Map();
app.use(asyncRoute(async (req,res,next) => {
  if (!req.path.startsWith('/api/')) return next();
  const previous = requestQueue;
  let release;
  requestQueue = new Promise(resolve => { release = resolve; });
  await previous;
  if (req.aborted || res.destroyed) { release(); return; }
  let scope;
  const finished=()=>{if(scope){scope.ended=true;scope.releaseIfReady();}else release();};
  res.once('finish',finished); res.once('close',finished);
  try {
    security.validateInput(req);
    const db = await getDB();
    if(req.aborted || res.destroyed) {release();return;}
    scope={db:structuredClone(db),pending:0,ended:false,releaseIfReady(){if(this.ended&&this.pending===0)release();}};
    requestState.run(scope,() => {
      try {
        security.authorize(req,readDB(),verifyAuthToken);
        if(req.path === '/api/auth/login') {
          const key = req.socket.remoteAddress || 'local';
          const now=Date.now();
          for(const [ip,attempt] of loginAttempts) if(attempt.until<=now) loginAttempts.delete(ip);
          const attempt=loginAttempts.get(key)||{count:0,until:now+60000};
          if(attempt.count>=20) { res.setHeader('Retry-After','60'); domain.fail('Demasiados intentos. Espera un minuto.',429); }
          attempt.count++; loginAttempts.set(key,attempt);
        }
        next();
      } catch(error) { next(error); }
    });
  } catch(error) { next(error); }
}));

// Initial connection attempt
connectDB();

let cacheDB = null;
let lastCacheTime = 0;
const CACHE_TTL_MS = 1500;

function readLocalJSON() {
  try {
    if (!fs.existsSync(DB_PATH)) {
      return ensureDBShape({});
    }
    const data = fs.readFileSync(DB_PATH, 'utf-8');
    return ensureDBShape(JSON.parse(data));
  } catch (err) {
    throw Object.assign(new Error('No se pudo leer la base de datos. No se sobrescribirá el archivo.'),{status:503,cause:err});
  }
}

function readDB() {
  return requestState.getStore()?.db || cacheDB || readLocalJSON();
}

async function getDB() {
  if(requestState.getStore()) return requestState.getStore().db;
  if(process.env.AUREA_STORAGE!=='local' && process.env.MONGODB_URI?.trim()) {
    await connectDB();
    if(!isMongoConnected()) throw Object.assign(new Error('MongoDB no está disponible.'),{status:503,diagCode:'DB_CONNECT'});
  }
  if (isMongoConnected()) {
    const now = Date.now();
    if (cacheDB && (now - lastCacheTime < CACHE_TTL_MS)) {
      return cacheDB;
    }
    try {
      const state = await fetchStateFromMongo();
      if (state) {
        cacheDB = ensureDBShape(state);
        lastCacheTime = now;
        try {
          atomicWrite(cacheDB);
        } catch (e) {}
        return cacheDB;
      }
    } catch (err) {
      throw Object.assign(new Error('No se pudo actualizar el estado de MongoDB.'),{status:503,cause:err,diagCode:'DB_FETCH',diagDetail:err?.name||'ERR'});
    }
  }
  return cacheDB || readLocalJSON();
}

// Awaited, fully synchronized writeDB
function atomicWrite(data) {
  fs.mkdirSync(path.dirname(DB_PATH),{recursive:true});
  const temporary = DB_PATH + '.' + crypto.randomUUID() + '.tmp';
  try { fs.writeFileSync(temporary,JSON.stringify(data,null,2),'utf8'); fs.renameSync(temporary,DB_PATH); }
  finally { if(fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}
async function writeDB(data) {
  ensureDBShape(data);
  if(isMongoConnected()) {
    await syncStateToMongo(data);
    try {
      atomicWrite(data);
    } catch (e) {
      console.warn('[DB] Cache write warning:', e.message);
    }
  } else {
    atomicWrite(data);
  }
  cacheDB=structuredClone(data); lastCacheTime=Date.now();
  return true;
}

async function syncArrayCollection(Model, list) {
  if (!Array.isArray(list)) return;
  const currentIds = list.map(x => x.id).filter(Boolean);
  if (list.length > 0) {
    const ops = list.map(item => ({
      replaceOne: {
        filter: { id: item.id },
        replacement: item,
        upsert: true
      }
    }));
    await Model.bulkWrite(ops);
  }
  if (currentIds.length > 0) {
    await Model.deleteMany({ id: { $nin: currentIds } });
  } else {
    await Model.deleteMany({});
  }
}

async function syncStateToMongo(db) {
  if (!isMongoConnected() || !db) return;
  const runTask = (label, promise) => Promise.resolve(promise).catch(err => {
    console.error('[DB] syncStateToMongo fallo en ' + label + ':', err);
    if (!err.diagCode) err.diagCode = 'DB_SYNC_' + label.toUpperCase();
    throw err;
  });
  const withoutTimestamps = obj => {
    const copy = { ...obj };
    delete copy.createdAt;
    delete copy.updatedAt;
    return copy;
  };
  try {
    const tasks = [];
    if (db.rates) tasks.push(runTask('Rates', models.Rates.findOneAndUpdate({}, withoutTimestamps(db.rates), { upsert: true })));
    if (db.puro24k) tasks.push(runTask('Puro24k', models.Puro24k.findOneAndUpdate({}, withoutTimestamps(db.puro24k), { upsert: true })));
    if (Array.isArray(db.items)) tasks.push(runTask('Item', syncArrayCollection(models.Item, db.items)));
    if (Array.isArray(db.clients)) tasks.push(runTask('Client', syncArrayCollection(models.Client, db.clients)));
    if (Array.isArray(db.suppliers)) tasks.push(runTask('Supplier', syncArrayCollection(models.Supplier, db.suppliers)));
    if (Array.isArray(db.orders)) tasks.push(runTask('Order', syncArrayCollection(models.Order, db.orders)));
    if (Array.isArray(db.payments)) tasks.push(runTask('Payment', syncArrayCollection(models.Payment, db.payments)));
    if (Array.isArray(db.categories)) tasks.push(runTask('Category', syncArrayCollection(models.Category, db.categories)));
    if (Array.isArray(db.subcategories)) tasks.push(runTask('Subcategory', syncArrayCollection(models.Subcategory, db.subcategories)));
    if (Array.isArray(db.paymentMethods)) tasks.push(runTask('PaymentMethod', syncArrayCollection(models.PaymentMethod, db.paymentMethods)));
    if (Array.isArray(db.cashMovements)) tasks.push(runTask('CashMovement', syncArrayCollection(models.CashMovement, db.cashMovements)));
    if (Array.isArray(db.users)) tasks.push(runTask('User', syncArrayCollection(models.User, db.users)));
    if (Array.isArray(db.sessions)) tasks.push(runTask('Session', syncArrayCollection(models.Session, db.sessions)));
    if (db.roles) {
      const rolesArr = Array.isArray(db.roles) ? db.roles : Object.values(db.roles);
      tasks.push(runTask('Role', syncArrayCollection(models.Role, rolesArr)));
    }

    await Promise.all(tasks);
  } catch (err) {
    const diagCode = err?.diagCode || 'DB_SYNC';
    const diagDetail = err?.code ? `${err.name}(${err.code})` : (err?.name || 'ERR');
    throw Object.assign(new Error('No se pudo guardar en MongoDB.'), {status:503,cause:err,diagCode,diagDetail});
  }
}

// Calculation Helpers for Weighted Averages
function calculateAverages(db) {
  const items = db.items || [];
  const puroPurchases = (db.puro24k && db.puro24k.purchases) || [];

  // 1. Promedio Costo Puro 24K (Ponderado de compras o fijado manualmente)
  let totalPuroGrams = 0;
  let totalPuroCost = 0;
  puroPurchases.forEach(p => {
    const g = Number(p.grams) || 0;
    const c = Number(p.costPerGram) || 0;
    totalPuroGrams += g;
    totalPuroCost += (g * c);
  });
  const promedioPuro24k = (db.rates && db.rates.override_promedioPuro24k !== undefined && db.rates.override_promedioPuro24k !== null)
    ? Number(db.rates.override_promedioPuro24k)
    : (totalPuroGrams > 0
        ? Math.round(totalPuroCost / totalPuroGrams)
        : Number(db.rates?.oro24k_fino_benchmark ?? 0));

  // 2. Promedio Nacional 18K (Ponderado en bóveda o fijado manualmente)
  const nationalItems = items.filter(i => i.category === 'nacional');
  let totalNatGrams = 0;
  let totalNatCost = 0;
  nationalItems.forEach(i => {
    const g = Number(i.weightGrams) || 0;
    const c = Number(i.costPerGram) || 0;
    totalNatGrams += g;
    totalNatCost += (g * c);
  });
  const promedioNacional = (db.rates && db.rates.override_promedioNacional !== undefined && db.rates.override_promedioNacional !== null)
    ? Number(db.rates.override_promedioNacional)
    : (totalNatGrams > 0
        ? Math.round(totalNatCost / totalNatGrams)
        : Number(db.rates?.oro18k_nacional_base ?? 0));

  // 3. Promedio Italiano 18K (Ponderado en bóveda o fijado manualmente)
  const italianItems = items.filter(i => i.category === 'italiano');
  let totalItGrams = 0;
  let totalItCost = 0;
  italianItems.forEach(i => {
    const g = Number(i.weightGrams) || 0;
    const c = Number(i.costPerGram) || 0;
    totalItGrams += g;
    totalItCost += (g * c);
  });
  const promedioItaliano = (db.rates && db.rates.override_promedioItaliano !== undefined && db.rates.override_promedioItaliano !== null)
    ? Number(db.rates.override_promedioItaliano)
    : (totalItGrams > 0
        ? Math.round(totalItCost / totalItGrams)
        : Number(db.rates?.oro18k_italiano_base ?? 0));

  // 4. Total Vault 18k Grams (All categories in vault: nacional, italiano, turco, etc.)
  let totalVaultGrams = 0;
  let totalVaultCost = 0;
  items.forEach(i => {
    const g = Number(i.weightGrams) || 0;
    const c = Number(i.costPerGram) || 0;
    totalVaultGrams += g;
    totalVaultCost += (g * c);
  });

  return {
    promedioPuro24k,
    promedioNacional,
    promedioItaliano,
    totalNatGrams: Number(totalNatGrams.toFixed(2)),
    totalItGrams: Number(totalItGrams.toFixed(2)),
    totalVault18kGrams: Number(totalVaultGrams.toFixed(2)),
    totalVault18kCost: totalVaultCost
  };
}

const business = domain.business({getDB,writeDB,calculateAverages});

// === API ROUTES ===

// 1. Executive Stats & Averages
app.get('/api/stats', (req, res) => {
  const db = readDB();
  const items = db.items || [];
  const clients = db.clients || [];
  const suppliers = db.suppliers || [];
  const orders = db.orders || [];
  const puro24k = db.puro24k || { stockGrams: 0, purchases: [], deliveries: [] };

  const averages = calculateAverages(db);

  const totalCxCPesos = clients.reduce((acc, c) => acc + (Number(c.currentDebtPesos) || 0), 0);
  const totalCxCGrams = clients.reduce((acc, c) => acc + (Number(c.currentDebtGrams) || 0), 0);
  const totalClientCreditInFavorPesos = clients.reduce((acc, c) => acc + (Number(c.creditBalancePesos) || 0), 0);

  const totalCxPPesos = suppliers.reduce((acc, s) => acc + (Number(s.balanceDuePesos) || 0), 0);
  const totalCxPGrams = suppliers.reduce((acc, s) => acc + (Number(s.balanceDueGrams) || 0), 0);
  const totalManoDeObraDue = suppliers.reduce((acc, s) => acc + (Number(s.balanceManoDeObra) || 0), 0);
  const totalPuroInHandsTalleres = suppliers.reduce((acc, s) => acc + (Number(s.puroInHandsGrams) || 0), 0);
  const totalCreditInFavorPesos = suppliers.reduce((acc, s) => acc + (Number(s.creditBalancePesos) || 0), 0);

  const totalDispatchedGrams = orders.reduce((acc, o) => acc + (Number(o.totalGrams) || 0), 0);
  const totalDispatchedPesos = orders.reduce((acc, o) => acc + (Number(o.totalAmount) || 0), 0);

  res.json({
    success: true,
    stats: {
      averages: {
        promedioPuro24k: averages.promedioPuro24k,
        promedioItaliano: averages.promedioItaliano,
        promedioNacional: averages.promedioNacional
      },
      puro24k: {
        stockGrams: Number((puro24k.stockGrams || 0).toFixed(2)),
        inTalleresGrams: Number(totalPuroInHandsTalleres.toFixed(2)),
        totalValueAtCost: Math.round((puro24k.stockGrams || 0) * averages.promedioPuro24k)
      },
      vault18k: {
        totalGrams: averages.totalVault18kGrams,
        italianGrams: averages.totalItGrams,
        nationalGrams: averages.totalNatGrams,
        totalItemsCount: items.length,
        totalCost: averages.totalVault18kCost
      },
      cxc: {
        totalPesos: totalCxCPesos,
        totalGrams: Number(totalCxCGrams.toFixed(2)),
        totalCreditInFavorPesos: totalClientCreditInFavorPesos,
        clientsWithDebt: clients.filter(c => (Number(c.currentDebtPesos) || 0) > 0).length
      },
      cxp: {
        totalPesos: totalCxPPesos,
        totalGrams: Number(totalCxPGrams.toFixed(2)),
        totalManoDeObra: totalManoDeObraDue,
        totalCreditInFavorPesos,
        suppliersCount: suppliers.length
      },
      sales: {
        totalOrders: orders.length,
        totalGramsDispatched: Number(totalDispatchedGrams.toFixed(2)),
        totalPesosDispatched: totalDispatchedPesos
      },
      rates: db.rates || {}
    }
  });
});

// 2. Gold Rates
app.get('/api/rates', (req, res) => {
  const db = readDB();
  const averages = calculateAverages(db);
  res.json({
    success: true,
    rates: {
      ...db.rates,
      promedioPuro24k: averages.promedioPuro24k,
      promedioItaliano: averages.promedioItaliano,
      promedioNacional: averages.promedioNacional
    }
  });
});

app.post('/api/rates', asyncRoute(async (req,res) => {
  const db = await getDB();
  db.rates = db.rates || {};
  const { promedioPuro24k, promedioNacional, promedioItaliano, retal_oro18k_compra, resetOverrides } = req.body;

  if (resetOverrides) {
    delete db.rates.override_promedioPuro24k;
    delete db.rates.override_promedioNacional;
    delete db.rates.override_promedioItaliano;
  } else {
    if (promedioPuro24k !== undefined && promedioPuro24k !== '') {
      const val = Number(promedioPuro24k);
      if (!isNaN(val) && val >= 0) {
        db.rates.override_promedioPuro24k = val;
        db.rates.oro24k_fino_benchmark = val;
      }
    }
    if (promedioNacional !== undefined && promedioNacional !== '') {
      const val = Number(promedioNacional);
      if (!isNaN(val) && val >= 0) {
        db.rates.override_promedioNacional = val;
        db.rates.oro18k_nacional_base = val;
      }
    }
    if (promedioItaliano !== undefined && promedioItaliano !== '') {
      const val = Number(promedioItaliano);
      if (!isNaN(val) && val >= 0) {
        db.rates.override_promedioItaliano = val;
        db.rates.oro18k_italiano_base = val;
      }
    }
  }

  if (retal_oro18k_compra !== undefined && retal_oro18k_compra !== '') {
    const val = Number(retal_oro18k_compra);
    if (!isNaN(val) && val >= 0) db.rates.retal_oro18k_compra = val;
  }

  db.rates.last_updated = new Date().toISOString();
  await writeDB(db);

  const averages = calculateAverages(db);
  res.json({
    success: true,
    rates: {
      ...db.rates,
      promedioPuro24k: averages.promedioPuro24k,
      promedioItaliano: averages.promedioItaliano,
      promedioNacional: averages.promedioNacional
    },
    message: 'Tasas actualizadas exitosamente.'
  });
}));

app.put('/api/rates', asyncRoute(async (req,res) => {
  const db = await getDB();
  db.rates = db.rates || {};
  const { promedioPuro24k, promedioNacional, promedioItaliano, retal_oro18k_compra, resetOverrides } = req.body;

  if (resetOverrides) {
    delete db.rates.override_promedioPuro24k;
    delete db.rates.override_promedioNacional;
    delete db.rates.override_promedioItaliano;
  } else {
    if (promedioPuro24k !== undefined && promedioPuro24k !== '') {
      const val = Number(promedioPuro24k);
      if (!isNaN(val) && val >= 0) {
        db.rates.override_promedioPuro24k = val;
        db.rates.oro24k_fino_benchmark = val;
      }
    }
    if (promedioNacional !== undefined && promedioNacional !== '') {
      const val = Number(promedioNacional);
      if (!isNaN(val) && val >= 0) {
        db.rates.override_promedioNacional = val;
        db.rates.oro18k_nacional_base = val;
      }
    }
    if (promedioItaliano !== undefined && promedioItaliano !== '') {
      const val = Number(promedioItaliano);
      if (!isNaN(val) && val >= 0) {
        db.rates.override_promedioItaliano = val;
        db.rates.oro18k_italiano_base = val;
      }
    }
  }

  if (retal_oro18k_compra !== undefined && retal_oro18k_compra !== '') {
    const val = Number(retal_oro18k_compra);
    if (!isNaN(val) && val >= 0) db.rates.retal_oro18k_compra = val;
  }

  db.rates.last_updated = new Date().toISOString();
  await writeDB(db);

  const averages = calculateAverages(db);
  res.json({
    success: true,
    rates: {
      ...db.rates,
      promedioPuro24k: averages.promedioPuro24k,
      promedioItaliano: averages.promedioItaliano,
      promedioNacional: averages.promedioNacional
    },
    message: 'Tasas actualizadas exitosamente.'
  });
}));

const round2 = v => Math.round((Number(v) || 0) * 100) / 100;

function findLinkedReceiptItem(db, delivery) {
  const items = db.items || [];
  if (delivery.itemCreatedId) {
    const byId = items.find(i => i.id === delivery.itemCreatedId);
    if (byId) return byId;
  }
  const g24 = Number(delivery.grams24kUsed) || 0;
  const g18 = Number(delivery.grams18kReceived) || 0;
  const prefix = `Recibido de ${delivery.supplierName || ''}.`;
  const metalToken = `Metal 24K utilizado: ${g24}g.`;
  const dDate = delivery.date ? String(delivery.date).slice(0, 10) : '';
  const candidates = items.filter(i =>
    typeof i.description === 'string' &&
    i.description.includes(prefix) &&
    i.description.includes(metalToken) &&
    (!dDate || i.dateAdded === dDate || Math.abs(Number(i.weightGrams) - g18) < 1e-6)
  );
  if (candidates.length === 1) return candidates[0];
  return candidates.find(i => Math.abs(Number(i.weightGrams) - g18) < 1e-6) || candidates[0] || null;
}

function extractDeliveryMoRate(delivery, linkedItem, supplier) {
  if (delivery.itemCreatedId && delivery.manoDeObraRate !== undefined) {
    return Number(delivery.manoDeObraRate) || 0;
  }
  if (Number(delivery.manoDeObraRate) > 0) return Number(delivery.manoDeObraRate);
  if (linkedItem && typeof linkedItem.description === 'string') {
    const match = linkedItem.description.match(/Mano de obra:\s*\$([\d.,]+)\/g/i);
    if (match) {
      const parsed = Number(match[1].replace(/[^\d]/g, ''));
      if (Number.isFinite(parsed) && parsed >= 0) return parsed;
    }
  }
  return Number(supplier?.manoDeObraPerGram) || 0;
}

// 3. Puro 24K Ledger & Maquila (Entregas y Recepciones con Talleres)
app.get('/api/puro', (req, res) => {
  const db = readDB();
  const averages = calculateAverages(db);
  res.json({
    success: true,
    puro: db.puro24k || { stockGrams: 0, purchases: [], deliveries: [] },
    averageCost: averages.promedioPuro24k
  });
});

// Registrar Compra de Puro 24K (Granalla/Lingotes)
app.post('/api/puro/purchase', asyncRoute(async (req,res) => {
  const db = await getDB();
  if (!db.puro24k) db.puro24k = { stockGrams: 0, purchases: [], deliveries: [] };

  const grams = domain.grams(req.body.grams,'Peso comprado');
  const costPerGram = Number(req.body.costPerGram) || 0;
  const supplierId = req.body.supplierId || '';
  const supplier = db.suppliers.find(s => s.id === supplierId);
  const supplierName = supplier ? supplier.name : (req.body.supplierName || 'Proveedor de Oro Fino');

  if (grams <= 0 || costPerGram <= 0) {
    return res.status(400).json({ success: false, message: 'Gramaje y costo por gramo deben ser mayores a cero.' });
  }

  const totalCost = (req.body.totalCost !== undefined && req.body.totalCost !== '' && Number(req.body.totalCost) > 0)
    ? domain.money(domain.number(req.body.totalCost, 'Total factura', { positive: true }))
    : domain.money(grams * costPerGram);

  const paymentMethod = domain.text(req.body.paymentMethod, 'Medio de pago', { fallback: '' }) || 'Transferencia Bancaria';

  const purchase = {
    id: 'pur-comp-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
    date: new Date().toISOString(),
    supplierId,
    supplierName,
    grams,
    costPerGram,
    totalCost,
    paymentMethod,
    invoiceRef: req.body.invoiceRef || 'S/N',
    notes: req.body.notes || 'Compra de granalla 24k pura'
  };

  db.puro24k.stockGrams = Number(((Number(db.puro24k.stockGrams) || 0) + grams).toFixed(2));
  db.puro24k.purchases.unshift(purchase);

  await writeDB(db);
  const averages = calculateAverages(db);
  res.status(201).json({ success: true, purchase, newPuroStock: db.puro24k.stockGrams, newAverageCost: averages.promedioPuro24k });
}));

// Registrar Entrega de Puro 24K a Taller / Proveedor
app.post('/api/puro/deliver', asyncRoute(async (req,res) => {
  const db = await getDB();
  if (!db.puro24k) db.puro24k = { stockGrams: 0, purchases: [], deliveries: [] };

  const grams24k = domain.grams(req.body.grams24k,'Peso entregado');
  const supplierId = req.body.supplierId;
  const supplier = db.suppliers.find(s => s.id === supplierId);

  if (!supplier) {
    return res.status(404).json({ success: false, message: 'Proveedor / Taller no encontrado.' });
  }
  if (grams24k <= 0) {
    return res.status(400).json({ success: false, message: 'Los gramos de 24K a entregar deben ser mayores a cero.' });
  }
  if (grams24k > (Number(db.puro24k.stockGrams) || 0)) {
    return res.status(400).json({ success: false, message: `Stock insuficiente de Puro 24K en bóveda (${db.puro24k.stockGrams}g disponible).` });
  }

  const averages = calculateAverages(db);

  // Deduct 24k from vault stock
  db.puro24k.stockGrams = Number(((Number(db.puro24k.stockGrams) || 0) - grams24k).toFixed(2));

  // Add to supplier's held 24k gold
  supplier.puroInHandsGrams = Number(((Number(supplier.puroInHandsGrams) || 0) + grams24k).toFixed(2));

  const deliveryRecord = {
    id: 'deliv-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
    type: 'entrega_puro',
    date: new Date().toISOString(),
    supplierId: supplier.id,
    supplierName: supplier.name,
    grams24k,
    costAtDelivery: averages.promedioPuro24k,
    notes: req.body.notes || 'Entrega de oro puro 24K para fundición y maquila'
  };

  db.puro24k.deliveries.unshift(deliveryRecord);
  await writeDB(db);

  res.status(201).json({ success: true, delivery: deliveryRecord, supplier });
}));

// Registrar Recepción de Joyería Terminada de Taller (Cobra Mano de Obra)
app.post('/api/puro/receive', asyncRoute(async (req,res) => {
  const db = await getDB();
  const {
    supplierId,
    grams24kUsed,
    grams18kReceived,
    category, // 'nacional' | 'italiano'
    subcategory,
    name,
    code,
    origin,
    manoDeObraRate, // $/g
    notes
  } = req.body;

  const supplier = db.suppliers.find(s => s.id === supplierId);
  if (!supplier) return res.status(404).json({ success: false, message: 'Proveedor / Taller no encontrado' });

  const g18k = domain.grams(grams18kReceived,'Peso recibido');
  const g24kUsed = domain.grams(grams24kUsed,'Puro consumido',true);
  if(g24kUsed > (Number(supplier.puroInHandsGrams)||0)) domain.fail('El puro consumido supera el metal entregado a este taller.');
  const moRate = Number(manoDeObraRate ?? supplier.manoDeObraPerGram ?? 22000);

  if (g18k <= 0) {
    return res.status(400).json({ success: false, message: 'Debe ingresar el peso en gramos recibido de joyería.' });
  }

  // Deduct from supplier held 24k gold if specified
  if (g24kUsed > 0) {
    supplier.puroInHandsGrams = Math.max(0, Number(((Number(supplier.puroInHandsGrams) || 0) - g24kUsed).toFixed(2)));
  }

  // Calculate Mano de Obra and consume existing Saldo a Favor (anticipo) if any
  const totalManoDeObra = domain.money(g18k * moRate);
  const availCredit = Number(supplier.creditBalancePesos) || 0;
  const creditApplied = Math.min(availCredit, totalManoDeObra);
  const netMoCharge = domain.money(totalManoDeObra - creditApplied);
  const oldSupplierDebt = domain.supplierDebt(supplier);
  supplier.creditBalancePesos = domain.money(availCredit - creditApplied);
  supplier.balanceManoDeObra = (Number(supplier.balanceManoDeObra) || 0) + netMoCharge;
  supplier.balanceDuePesos = oldSupplierDebt + netMoCharge;

  // Calculate actual cost per gram of the received 18K piece:
  // Metal cost in 18k = (Grams 24K * Average Cost 24K) / Grams 18K + Mano de obra
  const averages = calculateAverages(db);
  const metalCostPerGram18k = g24kUsed > 0 
    ? Math.round((g24kUsed * averages.promedioPuro24k) / g18k)
    : Math.round(averages.promedioPuro24k * 0.75); // Ley 750 benchmark

  const finalCostPerGram18k = metalCostPerGram18k + moRate;

  // Create or add to inventory lot
  const itemCode = code || `LOTE-${category === 'italiano' ? 'IT' : 'NC'}-${Math.floor(100 + Math.random() * 900)}`;
  const itemName = name || `Lote ${category === 'italiano' ? 'Oro Italiano' : 'Oro Nacional'} (${g18k}g)`;

  const newItem = {
    id: 'item-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
    code: itemCode,
    name: itemName,
    category: category || 'nacional',
    subcategory: subcategory || 'Cadenas',
    purity: '18K (750)',
    origin: origin || (supplier.city || 'Taller Nacional'),
    weightGrams: g18k,
    costPerGram: finalCostPerGram18k,
    manoDeObraPerGram: moRate,
    description: `Recibido de ${supplier.name}. Mano de obra: $${moRate.toLocaleString('es-CO')}/g. Metal 24K utilizado: ${g24kUsed}g.`,
    status: 'activo',
    dateAdded: new Date().toISOString().split('T')[0]
  };

  db.items.unshift(newItem);

  const deliveryRecord = {
    id: 'deliv-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
    type: 'recepcion_prenda',
    date: new Date().toISOString(),
    supplierId: supplier.id,
    supplierName: supplier.name,
    grams24kUsed: g24kUsed,
    grams18kReceived: g18k,
    category: category || 'nacional',
    manoDeObraRate: moRate,
    manoDeObraTotal: totalManoDeObra,
    creditApplied,
    itemCreatedId: newItem.id,
    notes: notes || `Recibido lote terminado de ${g18k}g`
  };

  if (!db.puro24k) db.puro24k = { stockGrams: 0, purchases: [], deliveries: [] };
  db.puro24k.deliveries.unshift(deliveryRecord);

  await writeDB(db);
  res.status(201).json({ success: true, item: newItem, delivery: deliveryRecord, supplier });
}));

app.put('/api/puro/purchase/:id', asyncRoute(async (req, res) => {
  const db = await getDB();
  if (!db.puro24k) db.puro24k = { stockGrams: 0, purchases: [], deliveries: [] };
  const idx = (db.puro24k.purchases || []).findIndex(p => p.id === req.params.id);
  if (idx === -1) return res.status(404).json({ success: false, message: 'Compra de oro puro no encontrada.' });

  const existing = db.puro24k.purchases[idx];
  const grams = domain.grams(req.body.grams ?? existing.grams, 'Peso comprado');
  const costPerGram = domain.number(req.body.costPerGram ?? existing.costPerGram, 'Costo por gramo', { positive: true });
  const totalCost = (req.body.totalCost !== undefined && req.body.totalCost !== '' && Number(req.body.totalCost) > 0)
    ? domain.money(domain.number(req.body.totalCost, 'Total factura', { positive: true }))
    : domain.money(grams * costPerGram);

  const deltaGrams = round2(grams - (Number(existing.grams) || 0));
  const newStock = round2((Number(db.puro24k.stockGrams) || 0) + deltaGrams);
  if (newStock < -1e-8) {
    domain.fail('El nuevo gramaje dejaría el stock de puro 24K en bóveda negativo.');
  }

  const supplierId = req.body.supplierId !== undefined ? String(req.body.supplierId || '') : (existing.supplierId || '');
  const supplier = supplierId ? db.suppliers.find(s => s.id === supplierId) : null;
  let supplierName;
  if (supplier) {
    supplierName = supplier.name;
  } else if (req.body.supplierName !== undefined && String(req.body.supplierName).trim()) {
    supplierName = domain.text(req.body.supplierName, 'Proveedor', { fallback: 'Proveedor de Oro Fino' });
  } else if (req.body.supplierId !== undefined && supplierId === '' && existing.supplierId) {
    supplierName = 'Proveedor de Oro Fino';
  } else {
    supplierName = existing.supplierName || 'Proveedor de Oro Fino';
  }

  db.puro24k.stockGrams = Math.max(0, newStock);
  db.puro24k.purchases[idx] = {
    ...existing,
    supplierId,
    supplierName,
    grams,
    costPerGram,
    totalCost,
    paymentMethod: req.body.paymentMethod !== undefined
      ? (domain.text(req.body.paymentMethod, 'Medio de pago', { fallback: '' }) || 'Transferencia Bancaria')
      : (existing.paymentMethod || 'Transferencia Bancaria'),
    invoiceRef: req.body.invoiceRef !== undefined ? (domain.text(req.body.invoiceRef, 'Referencia') || 'S/N') : (existing.invoiceRef || 'S/N'),
    notes: req.body.notes !== undefined ? domain.text(req.body.notes, 'Notas') : (existing.notes || '')
  };

  await writeDB(db);
  const averages = calculateAverages(db);
  res.json({
    success: true,
    purchase: db.puro24k.purchases[idx],
    newPuroStock: db.puro24k.stockGrams,
    newAverageCost: averages.promedioPuro24k
  });
}));

app.delete('/api/puro/purchase/:id', asyncRoute(async (req, res) => {
  const db = await getDB();
  if (!db.puro24k) db.puro24k = { stockGrams: 0, purchases: [], deliveries: [] };
  const target = (db.puro24k.purchases || []).find(p => p.id === req.params.id);
  if (!target) return res.status(404).json({ success: false, message: 'Compra de oro puro no encontrada.' });

  const newStock = round2((Number(db.puro24k.stockGrams) || 0) - (Number(target.grams) || 0));
  if (newStock < -1e-8) {
    domain.fail('No se puede reversar esta compra porque parte del oro ya fue entregado a talleres.');
  }

  db.puro24k.stockGrams = Math.max(0, newStock);
  db.puro24k.purchases = db.puro24k.purchases.filter(p => p.id !== req.params.id);

  await writeDB(db);
  const averages = calculateAverages(db);
  res.json({
    success: true,
    newPuroStock: db.puro24k.stockGrams,
    newAverageCost: averages.promedioPuro24k,
    message: `Compra de ${Number(target.grams || 0).toFixed(2)} g reversada correctamente.`
  });
}));

app.put('/api/puro/delivery/:id', asyncRoute(async (req, res) => {
  const db = await getDB();
  if (!db.puro24k) db.puro24k = { stockGrams: 0, purchases: [], deliveries: [] };
  const idx = (db.puro24k.deliveries || []).findIndex(d => d.id === req.params.id);
  if (idx === -1) return res.status(404).json({ success: false, message: 'Operación de maquila no encontrada.' });

  const existing = db.puro24k.deliveries[idx];

  if (existing.type === 'entrega_puro') {
    const oldGrams = Number(existing.grams24k) || 0;
    const newGrams = domain.grams(req.body.grams24k ?? oldGrams, 'Peso entregado');
    const newSupplierId = req.body.supplierId ?? existing.supplierId;
    const oldSupplier = db.suppliers.find(s => s.id === existing.supplierId);
    const newSupplier = db.suppliers.find(s => s.id === newSupplierId);
    if (!newSupplier) return res.status(404).json({ success: false, message: 'Proveedor / Taller no encontrado.' });

    if (oldSupplier && oldSupplier.id === newSupplier.id) {
      const delta = round2(newGrams - oldGrams);
      const vaultAfter = round2((Number(db.puro24k.stockGrams) || 0) - delta);
      const handsAfter = round2((Number(newSupplier.puroInHandsGrams) || 0) + delta);
      if (vaultAfter < -1e-8) domain.fail(`Stock insuficiente de Puro 24K en bóveda (${db.puro24k.stockGrams}g disponible).`);
      if (handsAfter < -1e-8) domain.fail('No se puede reducir la entrega porque el taller ya consumió ese metal.');
      db.puro24k.stockGrams = Math.max(0, vaultAfter);
      newSupplier.puroInHandsGrams = Math.max(0, handsAfter);
    } else {
      if (oldSupplier) {
        const oldHandsAfter = round2((Number(oldSupplier.puroInHandsGrams) || 0) - oldGrams);
        if (oldHandsAfter < -1e-8) domain.fail('No se puede cambiar el taller porque el taller anterior ya consumió parte de ese oro.');
        oldSupplier.puroInHandsGrams = Math.max(0, oldHandsAfter);
      }
      const vaultAfter = round2((Number(db.puro24k.stockGrams) || 0) + (oldSupplier ? oldGrams : 0) - newGrams);
      if (vaultAfter < -1e-8) domain.fail(`Stock insuficiente de Puro 24K en bóveda (${db.puro24k.stockGrams}g disponible).`);
      db.puro24k.stockGrams = Math.max(0, vaultAfter);
      newSupplier.puroInHandsGrams = round2((Number(newSupplier.puroInHandsGrams) || 0) + newGrams);
    }

    const costAtDelivery = req.body.costAtDelivery !== undefined
      ? domain.number(req.body.costAtDelivery, 'Costo de entrega', { min: 0 })
      : (Number(existing.costAtDelivery) || 0);

    db.puro24k.deliveries[idx] = {
      ...existing,
      supplierId: newSupplier.id,
      supplierName: newSupplier.name,
      grams24k: newGrams,
      costAtDelivery,
      notes: req.body.notes !== undefined ? domain.text(req.body.notes, 'Notas') : (existing.notes || '')
    };

    await writeDB(db);
    return res.json({ success: true, delivery: db.puro24k.deliveries[idx], supplier: newSupplier });
  }

  // recepcion_prenda
  const supplier = db.suppliers.find(s => s.id === existing.supplierId);
  if (!supplier) return res.status(404).json({ success: false, message: 'Proveedor / Taller no encontrado.' });
  const linkedItem = findLinkedReceiptItem(db, existing);
  const oldG18 = Number(existing.grams18kReceived) || 0;
  const oldG24 = Number(existing.grams24kUsed) || 0;
  const oldMoRate = extractDeliveryMoRate(existing, linkedItem, supplier);
  const oldMoTotal = Number(existing.manoDeObraTotal) > 0 ? Number(existing.manoDeObraTotal) : domain.money(oldG18 * oldMoRate);

  const newG18 = domain.grams(req.body.grams18kReceived ?? oldG18, 'Peso recibido');
  const newG24 = domain.grams(req.body.grams24kUsed ?? oldG24, 'Puro consumido', true);
  const newMoRate = domain.number(req.body.manoDeObraRate, 'Mano de obra', { min: 0, fallback: oldMoRate });

  const delta24 = round2(newG24 - oldG24);
  const handsAfter = round2((Number(supplier.puroInHandsGrams) || 0) - delta24);
  if (handsAfter < -1e-8) {
    domain.fail('El puro consumido supera el metal disponible en este taller.');
  }

  let newItemWeight = null;
  if (linkedItem) {
    newItemWeight = round2((Number(linkedItem.weightGrams) || 0) + round2(newG18 - oldG18));
    if (newItemWeight < -1e-8) {
      domain.fail('El lote vinculado ya fue parcialmente despachado y no puede reducirse por debajo de lo vendido.');
    }
  }

  supplier.puroInHandsGrams = Math.max(0, handsAfter);
  const newMoTotal = domain.money(newG18 * newMoRate);
  const oldCreditApplied = Number(existing.creditApplied) || 0;
  const oldNetMo = Math.max(0, oldMoTotal - oldCreditApplied);
  const oldDue = domain.supplierDebt(supplier);
  const debtRemoved = Math.min(oldDue, oldNetMo);
  const extraPaid = domain.money(oldNetMo - debtRemoved);
  const availCreditAfterRollback = domain.money((Number(supplier.creditBalancePesos) || 0) + oldCreditApplied + extraPaid);
  const dueAfterRollback = domain.money(oldDue - debtRemoved);
  const moAfterRollback = Math.min(dueAfterRollback, Math.max(0, (Number(supplier.balanceManoDeObra) || 0) - debtRemoved));

  const newCreditApplied = Math.min(availCreditAfterRollback, newMoTotal);
  const newNetMo = domain.money(newMoTotal - newCreditApplied);
  supplier.creditBalancePesos = domain.money(availCreditAfterRollback - newCreditApplied);
  supplier.balanceManoDeObra = domain.money(moAfterRollback + newNetMo);
  supplier.balanceDuePesos = domain.money(dueAfterRollback + newNetMo);

  const newCategory = req.body.category !== undefined ? (domain.text(req.body.category, 'Categoría') || existing.category || 'nacional') : (existing.category || linkedItem?.category || 'nacional');
  if (linkedItem) {
    const averages = calculateAverages(db);
    const metalCostPerGram18k = newG24 > 0
      ? Math.round((newG24 * averages.promedioPuro24k) / newG18)
      : Math.round(averages.promedioPuro24k * 0.75);
    linkedItem.weightGrams = Math.max(0, newItemWeight);
    linkedItem.costPerGram = metalCostPerGram18k + newMoRate;
    linkedItem.manoDeObraPerGram = newMoRate;
    linkedItem.category = newCategory;
    if (req.body.subcategory !== undefined && String(req.body.subcategory).trim()) {
      linkedItem.subcategory = domain.text(req.body.subcategory, 'Subcategoría');
    }
    if (req.body.name !== undefined && String(req.body.name).trim()) {
      linkedItem.name = domain.text(req.body.name, 'Descripción del lote');
    }
    linkedItem.description = `Recibido de ${supplier.name}. Mano de obra: $${newMoRate.toLocaleString('es-CO')}/g. Metal 24K utilizado: ${newG24}g.`;
  }

  db.puro24k.deliveries[idx] = {
    ...existing,
    grams24kUsed: newG24,
    grams18kReceived: newG18,
    category: newCategory,
    manoDeObraRate: newMoRate,
    manoDeObraTotal: newMoTotal,
    creditApplied: newCreditApplied,
    itemCreatedId: linkedItem ? linkedItem.id : (existing.itemCreatedId || ''),
    notes: req.body.notes !== undefined ? domain.text(req.body.notes, 'Notas') : `Recibido lote terminado de ${newG18}g`
  };

  await writeDB(db);
  res.json({ success: true, delivery: db.puro24k.deliveries[idx], supplier, item: linkedItem });
}));

app.delete('/api/puro/delivery/:id', asyncRoute(async (req, res) => {
  const db = await getDB();
  if (!db.puro24k) db.puro24k = { stockGrams: 0, purchases: [], deliveries: [] };
  const target = (db.puro24k.deliveries || []).find(d => d.id === req.params.id);
  if (!target) return res.status(404).json({ success: false, message: 'Operación de maquila no encontrada.' });

  const supplier = db.suppliers.find(s => s.id === target.supplierId);

  if (target.type === 'entrega_puro') {
    const g24 = Number(target.grams24k) || 0;
    if (supplier) {
      const handsAfter = round2((Number(supplier.puroInHandsGrams) || 0) - g24);
      if (handsAfter < -1e-8) {
        domain.fail('No se puede reversar esta entrega porque el taller ya consumió parte de ese oro puro.');
      }
      supplier.puroInHandsGrams = Math.max(0, handsAfter);
    }
    db.puro24k.stockGrams = round2((Number(db.puro24k.stockGrams) || 0) + g24);
  } else {
    const linkedItem = findLinkedReceiptItem(db, target);
    if (linkedItem) {
      const hasOrders = (db.orders || []).some(o => (o.items || []).some(line => line.itemId === linkedItem.id));
      if (hasOrders) {
        domain.fail('No se puede reversar esta recepción porque el lote ya tiene despachos asociados.');
      }
      db.items = db.items.filter(i => i.id !== linkedItem.id);
    }

    if (supplier) {
      const g24Used = Number(target.grams24kUsed) || 0;
      const g18 = Number(target.grams18kReceived) || 0;
      const moRate = extractDeliveryMoRate(target, linkedItem, supplier);
      const oldMoTotal = Number(target.manoDeObraTotal) > 0 ? Number(target.manoDeObraTotal) : domain.money(g18 * moRate);
      const oldCreditApplied = Number(target.creditApplied) || 0;
      const oldNetMo = Math.max(0, oldMoTotal - oldCreditApplied);
      const oldDue = domain.supplierDebt(supplier);
      const debtRemoved = Math.min(oldDue, oldNetMo);
      const extraPaid = domain.money(oldNetMo - debtRemoved);
      supplier.puroInHandsGrams = round2((Number(supplier.puroInHandsGrams) || 0) + g24Used);
      supplier.creditBalancePesos = domain.money((Number(supplier.creditBalancePesos) || 0) + oldCreditApplied + extraPaid);
      supplier.balanceDuePesos = domain.money(oldDue - debtRemoved);
      supplier.balanceManoDeObra = Math.min(supplier.balanceDuePesos, Math.max(0, (Number(supplier.balanceManoDeObra) || 0) - debtRemoved));
    }
  }

  db.puro24k.deliveries = db.puro24k.deliveries.filter(d => d.id !== req.params.id);
  await writeDB(db);
  res.json({ success: true, message: 'Operación de maquila reversada correctamente.' });
}));

// 4. Items (Prendas y Lotes por gramo - SIN conteo de piezas y SIN precio fijo de venta)
app.get('/api/items', (req, res) => {
  const db = readDB();
  let list = db.items || [];
  const { category, search } = req.query;

  if (category && category !== 'all') {
    list = list.filter(i => i.category.toLowerCase() === category.toLowerCase());
  }
  if (search) {
    const q = search.toLowerCase();
    list = list.filter(i =>
      i.code.toLowerCase().includes(q) ||
      i.name.toLowerCase().includes(q) ||
      (i.subcategory && i.subcategory.toLowerCase().includes(q)) ||
      (i.description && i.description.toLowerCase().includes(q))
    );
  }
  res.json({ success: true, items: list });
});

app.post('/api/items', asyncRoute(async (req,res) => {
  const db = await getDB();
  const averages = calculateAverages(db);

  if(req.body.code && db.items.some(item=>item.code===req.body.code)) domain.fail('Ya existe un lote con ese código.');
  domain.grams(req.body.weightGrams,'Peso del lote');
  const category = req.body.category || 'italiano';
  const defaultCost = category === 'italiano' ? averages.promedioItaliano : averages.promedioNacional;

  const newItem = {
    id: 'item-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
    code: req.body.code || `PRE-${Math.floor(100 + Math.random() * 900)}`,
    name: req.body.name || 'Lote Joyería Mayorista',
    category: category,
    subcategory: req.body.subcategory || 'Cadenas',
    purity: '18K (750)',
    origin: req.body.origin || (category === 'italiano' ? 'Vicenza, Italia' : 'Medellín, Colombia'),
    weightGrams: Math.max(0, Number(req.body.weightGrams) || 0),
    costPerGram: Math.max(0, Number(req.body.costPerGram ?? defaultCost)),
    description: req.body.description || '',
    status: 'activo',
    dateAdded: new Date().toISOString().split('T')[0]
  };

  db.items.unshift(newItem);
  await writeDB(db);
  res.status(201).json({ success: true, item: newItem });
}));

app.put('/api/items/:id', asyncRoute(async (req,res) => {
  req.body=Object.fromEntries(Object.entries(req.body).filter(([key])=>["code","name","category","subcategory","purity","origin","description","status","weightGrams","costPerGram"].includes(key)));
  const db = await getDB();
  const idx = db.items.findIndex(i => i.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ success: false, message: 'Prenda no encontrada' });
  }

  const it = db.items[idx];
  const nextCode = req.body.code !== undefined ? (String(req.body.code).trim() || it.code) : it.code;
  const nextName = req.body.name !== undefined ? (String(req.body.name).trim() || it.name) : it.name;
  if(nextCode && db.items.some(item=>item.id!==it.id&&item.code===nextCode)) domain.fail('Ya existe otro lote con ese código.');
  db.items[idx] = {
    ...it,
    ...req.body,
    id: it.id,
    code: nextCode,
    name: nextName,
    weightGrams: isNaN(Number(req.body.weightGrams)) ? it.weightGrams : Math.max(0, Number(req.body.weightGrams)),
    costPerGram: isNaN(Number(req.body.costPerGram)) ? it.costPerGram : Math.max(0, Number(req.body.costPerGram))
  };

  // Clean out legacy keys if present
  delete db.items[idx].piecesCount;
  delete db.items[idx].pricePerGram;
  delete db.items[idx].minPricePerGram;

  await writeDB(db);
  res.json({ success: true, item: db.items[idx] });
}));

app.delete('/api/items/:id', asyncRoute(async (req,res) => {
  const db = await getDB();
  if(!db.items.some(item=>item.id===req.params.id)) domain.fail('Lote no encontrado.',404);
  if(db.orders.some(order=>order.items?.some(line=>line.itemId===req.params.id))) domain.fail('El lote tiene despachos asociados y debe conservarse para el historial.');
  db.items = db.items.filter(i => i.id !== req.params.id);
  await writeDB(db);
  res.json({ success: true, message: 'Lote retirado de inventario' });
}));

// Helper for category slug generation
function slugifyCategory(text) {
  return text
    .toString()
    .toLowerCase()
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, '-')
    .replace(/[^\w\-]+/g, '')
    .replace(/\-\-+/g, '-');
}

// 4.1 Categories (Categorías dinámicas de prendas/lotes)
app.get('/api/categories', asyncRoute(async (req,res) => {
  const db = await getDB();
  res.json({ success:true,categories:db.categories || [] });
}));

app.post('/api/categories', asyncRoute(async (req,res) => {
  const db = await getDB();
  db.categories = db.categories || [];

  const name = (req.body.name || '').trim();
  if (!name) {
    return res.status(400).json({ success: false, message: 'El nombre de la categoría es obligatorio' });
  }

  let slug = req.body.slug ? slugifyCategory(req.body.slug) : slugifyCategory(name);
  if (!slug) slug = 'cat-' + Date.now();

  // Ensure unique slug
  let uniqueSlug = slug;
  let counter = 1;
  while (db.categories.some(c => c.slug === uniqueSlug)) {
    uniqueSlug = `${slug}-${counter++}`;
  }

  const newCat = {
    id: 'cat-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
    name: name,
    slug: uniqueSlug,
    badgeText: (req.body.badgeText || name).trim(),
    badgeClass: req.body.badgeClass || 'badge-custom',
    color: req.body.color || '#d4af37',
    description: (req.body.description || '').trim()
  };

  db.categories.push(newCat);
  await writeDB(db);
  res.status(201).json({ success: true, category: newCat });
}));

app.put('/api/categories/:id', asyncRoute(async (req,res) => {
  const db = await getDB();
  db.categories = db.categories || [];
  const idx = db.categories.findIndex(c => c.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ success: false, message: 'Categoría no encontrada' });
  }

  const oldSlug = db.categories[idx].slug;
  const newName = (req.body.name || db.categories[idx].name).trim();
  let newSlug = req.body.slug ? slugifyCategory(req.body.slug) : db.categories[idx].slug;
  if(['nacional','italiano'].includes(oldSlug)&&newSlug!==oldSlug) domain.fail('El código de las categorías base no puede modificarse.');
  if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(newSlug)) domain.fail('Código de categoría inválido.');
  if(db.categories.some(category=>category.id!==req.params.id&&category.slug===newSlug)) domain.fail('El código de categoría ya existe.');
  domain.text(newName,'Nombre de categoría',{required:true});

  // If slug changed, update items using old slug
  if (newSlug !== oldSlug) {
    if (db.items && Array.isArray(db.items)) {
      db.items.forEach(it => {
        if (it.category === oldSlug) {
          it.category = newSlug;
        }
      });
    }
  }

  db.categories[idx] = {
    ...db.categories[idx],
    id: db.categories[idx].id,
    name: newName,
    slug: newSlug,
    badgeText: (req.body.badgeText || db.categories[idx].badgeText || newName).trim(),
    color: req.body.color || db.categories[idx].color || '#d4af37',
    description: req.body.description !== undefined ? req.body.description.trim() : db.categories[idx].description
  };

  await writeDB(db);
  res.json({ success: true, category: db.categories[idx] });
}));

app.delete('/api/categories/:id', asyncRoute(async (req,res) => {
  const db = await getDB();
  db.categories = db.categories || [];
  const target = db.categories.find(c => c.id === req.params.id);
  if (!target) {
    return res.status(404).json({ success: false, message: 'Categoría no encontrada' });
  }

  if (db.categories.length <= 1) {
    return res.status(400).json({ success: false, message: 'No puedes eliminar la única categoría existente.' });
  }

  const deletedSlug = target.slug;
  db.categories = db.categories.filter(c => c.id !== req.params.id);

  // If items exist with this category slug, reassign them to first remaining category
  const fallbackCat = db.categories[0].slug;
  let reassignedCount = 0;
  if (db.items && Array.isArray(db.items)) {
    db.items.forEach(it => {
      if (it.category === deletedSlug) {
        it.category = fallbackCat;
        reassignedCount++;
      }
    });
  }

  await writeDB(db);
  res.json({ 
    success: true, 
    message: `Categoría "${target.name}" eliminada correctamente.${reassignedCount > 0 ? ` ${reassignedCount} lotes reasignados a "${fallbackCat}".` : ''}` 
  });
}));

// 4.2 Subcategories (Subcategorías dinámicas de prendas/lotes)
app.get('/api/subcategories', asyncRoute(async (req, res) => {
  const db = await getDB();
  res.json({ success: true, subcategories: ensureSubcategories(db) });
}));

app.post('/api/subcategories', asyncRoute(async (req, res) => {
  const db = await getDB();
  ensureSubcategories(db);

  const name = domain.text(req.body.name, 'Nombre de subcategoría', { required: true });
  if (db.subcategories.some(s => String(s.name || '').trim().toLowerCase() === name.toLowerCase())) {
    domain.fail('Ya existe una subcategoría con ese nombre.');
  }

  const label = domain.text(req.body.label, 'Etiqueta') || name;
  const description = domain.text(req.body.description, 'Descripción');
  const subcategory = {
    id: 'subcat-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
    name,
    label,
    description
  };

  db.subcategories.push(subcategory);
  await writeDB(db);
  res.status(201).json({ success: true, subcategory });
}));

app.put('/api/subcategories/:id', asyncRoute(async (req, res) => {
  const db = await getDB();
  ensureSubcategories(db);
  const idx = db.subcategories.findIndex(s => s.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ success: false, message: 'Subcategoría no encontrada' });
  }

  const existing = db.subcategories[idx];
  const newName = domain.text(req.body.name !== undefined ? req.body.name : existing.name, 'Nombre de subcategoría', { required: true });
  if (db.subcategories.some(s => s.id !== req.params.id && String(s.name || '').trim().toLowerCase() === newName.toLowerCase())) {
    domain.fail('Ya existe una subcategoría con ese nombre.');
  }

  const newLabel = req.body.label !== undefined
    ? (domain.text(req.body.label, 'Etiqueta') || newName)
    : (existing.label || newName);
  const newDescription = req.body.description !== undefined
    ? domain.text(req.body.description, 'Descripción')
    : (existing.description || '');

  if (newName !== existing.name && Array.isArray(db.items)) {
    db.items.forEach(it => {
      if (it.subcategory === existing.name) {
        it.subcategory = newName;
      }
    });
  }

  db.subcategories[idx] = {
    ...existing,
    id: existing.id,
    name: newName,
    label: newLabel,
    description: newDescription
  };

  await writeDB(db);
  res.json({ success: true, subcategory: db.subcategories[idx] });
}));

app.delete('/api/subcategories/:id', asyncRoute(async (req, res) => {
  const db = await getDB();
  ensureSubcategories(db);
  const target = db.subcategories.find(s => s.id === req.params.id);
  if (!target) {
    return res.status(404).json({ success: false, message: 'Subcategoría no encontrada' });
  }
  if (db.subcategories.length <= 1) {
    return res.status(400).json({ success: false, message: 'No puedes eliminar la única subcategoría existente.' });
  }

  db.subcategories = db.subcategories.filter(s => s.id !== req.params.id);
  const fallbackSub = db.subcategories[0].name;
  let reassignedCount = 0;
  if (Array.isArray(db.items)) {
    db.items.forEach(it => {
      if (it.subcategory === target.name) {
        it.subcategory = fallbackSub;
        reassignedCount++;
      }
    });
  }

  await writeDB(db);
  res.json({
    success: true,
    message: `Subcategoría "${target.name}" eliminada correctamente.${reassignedCount > 0 ? ` ${reassignedCount} lotes reasignados a "${fallbackSub}".` : ''}`
  });
}));

// 5. Clients & Cuentas por Cobrar (CxC)
app.get('/api/clients', (req, res) => {
  const db = readDB();
  res.json({ success: true, clients: db.clients || [] });
});

app.post('/api/clients', asyncRoute(async (req,res) => {
  const db = await getDB();
  const tradeName = (req.body.tradeName || req.body.name || '').trim();
  const name = (req.body.name || tradeName).trim();

  if (!tradeName) {
    return res.status(400).json({ success: false, message: 'La razón social o nombre comercial es obligatoria.' });
  }

  const newClient = {
    id: 'cli-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
    name: name,
    tradeName: tradeName,
    documentType: req.body.documentType || 'NIT',
    documentNumber: req.body.documentNumber || '',
    phone: req.body.phone || '',
    city: req.body.city || '',
    creditLimitPesos: Number(req.body.creditLimitPesos ?? 50000000),
    creditLimitGrams: Number(req.body.creditLimitGrams ?? 150),
    currentDebtPesos: 0,
    currentDebtGrams: 0,
    creditBalancePesos: 0,
    riskLevel: req.body.riskLevel || 'A - Excelente',
    status: 'activo',
    lastPaymentDate: new Date().toISOString().split('T')[0]
  };

  db.clients.unshift(newClient);
  await writeDB(db);
  res.status(201).json({ success: true, client: newClient });
}));

app.put('/api/clients/:id', asyncRoute(async (req,res) => {
  req.body=Object.fromEntries(Object.entries(req.body).filter(([key])=>["name","tradeName","documentType","documentNumber","phone","city","riskLevel","status","creditLimitPesos","creditLimitGrams"].includes(key)));
  const db = await getDB();
  const idx = db.clients.findIndex(c => c.id === req.params.id);
  if (idx === -1) return res.status(404).json({ success: false, message: 'Joyería no encontrada' });

  const cl = db.clients[idx];
  db.clients[idx] = {
    ...cl,
    ...req.body,
    id: cl.id,
    name: req.body.name !== undefined ? (req.body.name.trim() || cl.name) : cl.name,
    tradeName: req.body.tradeName !== undefined ? (req.body.tradeName.trim() || cl.tradeName) : cl.tradeName,
    creditLimitPesos: isNaN(Number(req.body.creditLimitPesos)) ? cl.creditLimitPesos : Math.max(0, Number(req.body.creditLimitPesos)),
    creditLimitGrams: isNaN(Number(req.body.creditLimitGrams)) ? cl.creditLimitGrams : Math.max(0, Number(req.body.creditLimitGrams)),
    currentDebtPesos: isNaN(Number(req.body.currentDebtPesos)) ? cl.currentDebtPesos : Math.max(0, Number(req.body.currentDebtPesos)),
    currentDebtGrams: isNaN(Number(req.body.currentDebtGrams)) ? cl.currentDebtGrams : Math.max(0, Number(req.body.currentDebtGrams))
  };
  await writeDB(db);
  res.json({ success: true, client: db.clients[idx], message: 'Joyería actualizada correctamente' });
}));

app.put('/api/clients/:id/balance', asyncRoute(async (req, res) => {
  const db = await getDB();
  const idx = db.clients.findIndex(c => c.id === req.params.id);
  if (idx === -1) return res.status(404).json({ success: false, message: 'Joyería no encontrada' });

  const cl = db.clients[idx];
  const currentDebtPesos = domain.money(domain.number(req.body.currentDebtPesos ?? cl.currentDebtPesos ?? 0, 'Saldo en pesos', { min: 0 }));
  const creditBalancePesos = domain.own(req.body, 'creditBalancePesos')
    ? domain.money(domain.number(req.body.creditBalancePesos, 'Saldo a favor', { min: 0 }))
    : (Number(cl.creditBalancePesos) || 0);
  if (creditBalancePesos > 0 && currentDebtPesos > 0) {
    domain.fail('Un cliente no puede tener deuda CxC y saldo a favor simultáneamente.');
  }
  const averages = calculateAverages(db);
  const currentDebtGrams = (req.body.currentDebtGrams !== undefined && req.body.currentDebtGrams !== '')
    ? round2(domain.number(req.body.currentDebtGrams, 'Saldo en gramos', { min: 0 }))
    : (averages.promedioNacional > 0 ? round2(currentDebtPesos / averages.promedioNacional) : 0);

  cl.currentDebtPesos = currentDebtPesos;
  cl.currentDebtGrams = currentDebtGrams;
  cl.creditBalancePesos = creditBalancePesos;
  domain.refreshOrderBalances(db, cl.id);

  await writeDB(db);
  res.json({ success: true, client: cl, message: 'Saldo de la joyería actualizado correctamente.' });
}));

app.delete('/api/clients/:id', asyncRoute(async (req,res) => {
  const db = await getDB();
  const client = db.clients.find(c => c.id === req.params.id);
  if (!client) return res.status(404).json({ success: false, message: 'Joyería no encontrada' });

  if ((Number(client.currentDebtPesos) || 0) > 0 || (Number(client.currentDebtGrams) || 0) > 0 || (Number(client.creditBalancePesos) || 0) > 0) {
    return res.status(400).json({
      success: false,
      message: `No se puede eliminar la joyería "${client.tradeName || client.name}" porque tiene una cartera pendiente de $${(Number(client.currentDebtPesos) || 0).toLocaleString('es-CO')} (${Number(client.currentDebtGrams) || 0}g 18K) o saldo a favor de $${(Number(client.creditBalancePesos) || 0).toLocaleString('es-CO')}. Debe estar a paz y salvo.`
    });
  }

  if(db.orders.some(order=>order.clientId===req.params.id)||db.payments.some(payment=>payment.entityId===req.params.id)) domain.fail('El cliente tiene historial. Puedes inactivarlo para conservar sus registros.');
  db.clients = db.clients.filter(c => c.id !== req.params.id);
  await writeDB(db);
  res.json({ success: true, message: `Joyería "${client.tradeName || client.name}" eliminada correctamente` });
}));

// 6. Suppliers & Cuentas por Pagar (CxP con Mano de Obra y Oro Puro en poder)
app.get('/api/suppliers', (req, res) => {
  const db = readDB();
  res.json({ success: true, suppliers: db.suppliers || [] });
});

app.post('/api/suppliers', asyncRoute(async (req,res) => {
  const db = await getDB();
  domain.text(req.body.name,'Nombre del proveedor',{required:true});
  const balanceDuePesos = Number(req.body.balanceDuePesos) || 0;
  const creditBalancePesos = Number(req.body.creditBalancePesos) || 0;
  if (balanceDuePesos > 0 && creditBalancePesos > 0) {
    domain.fail('Un proveedor no puede tener deuda pendiente y saldo a favor al mismo tiempo.');
  }
  const newSupplier = {
    id: 'sup-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
    name: (req.body.name || '').trim(),
    contact: req.body.contact || '',
    category: req.body.category || 'Taller Nacional / Vaciado',
    phone: req.body.phone || '',
    city: req.body.city || '',
    manoDeObraPerGram: Number(req.body.manoDeObraPerGram ?? 22000),
    puroInHandsGrams: 0,
    balanceManoDeObra: 0,
    balanceDuePesos,
    balanceDueGrams: Number(req.body.balanceDueGrams) || 0,
    creditBalancePesos,
    status: 'activo'
  };

  db.suppliers.unshift(newSupplier);
  await writeDB(db);
  res.status(201).json({ success: true, supplier: newSupplier });
}));

app.put('/api/suppliers/:id', asyncRoute(async (req,res) => {
  req.body=Object.fromEntries(Object.entries(req.body).filter(([key])=>["name","contact","category","phone","city","status","manoDeObraPerGram"].includes(key)));
  const db = await getDB();
  const idx = db.suppliers.findIndex(s => s.id === req.params.id);
  if (idx === -1) return res.status(404).json({ success: false, message: 'Proveedor no encontrado' });

  const sup = db.suppliers[idx];
  db.suppliers[idx] = {
    ...sup,
    ...req.body,
    id: sup.id,
    name: req.body.name ? req.body.name.trim() : sup.name,
    manoDeObraPerGram: isNaN(Number(req.body.manoDeObraPerGram)) ? sup.manoDeObraPerGram : Math.max(0, Number(req.body.manoDeObraPerGram)),
    balanceDuePesos: isNaN(Number(req.body.balanceDuePesos)) ? sup.balanceDuePesos : Math.max(0, Number(req.body.balanceDuePesos)),
    balanceDueGrams: isNaN(Number(req.body.balanceDueGrams)) ? sup.balanceDueGrams : Math.max(0, Number(req.body.balanceDueGrams)),
    puroInHandsGrams: isNaN(Number(req.body.puroInHandsGrams)) ? sup.puroInHandsGrams : Math.max(0, Number(req.body.puroInHandsGrams)),
    balanceManoDeObra: isNaN(Number(req.body.balanceManoDeObra)) ? sup.balanceManoDeObra : Math.max(0, Number(req.body.balanceManoDeObra))
  };
  await writeDB(db);
  res.json({ success: true, supplier: db.suppliers[idx], message: 'Proveedor actualizado correctamente' });
}));

app.put('/api/suppliers/:id/balance', asyncRoute(async (req, res) => {
  const db = await getDB();
  const idx = db.suppliers.findIndex(s => s.id === req.params.id);
  if (idx === -1) return res.status(404).json({ success: false, message: 'Proveedor no encontrado' });

  const sup = db.suppliers[idx];
  const oldMo = Number(sup.balanceManoDeObra) || 0;
  const oldDue = domain.supplierDebt(sup);
  const otherDue = Math.max(0, oldDue - oldMo);

  const puroInHandsGrams = domain.own(req.body, 'puroInHandsGrams')
    ? round2(domain.number(req.body.puroInHandsGrams, 'Oro puro en poder', { min: 0 }))
    : (Number(sup.puroInHandsGrams) || 0);
  const hasMo = domain.own(req.body, 'balanceManoDeObra');
  const hasDue = domain.own(req.body, 'balanceDuePesos');
  let balanceManoDeObra = hasMo
    ? domain.money(domain.number(req.body.balanceManoDeObra, 'Saldo mano de obra', { min: 0 }))
    : oldMo;
  let balanceDuePesos;
  if (hasDue) {
    const reqDue = domain.money(domain.number(req.body.balanceDuePesos, 'Saldo total CxP', { min: 0 }));
    if (reqDue < balanceManoDeObra) {
      if (hasMo && balanceManoDeObra > oldMo) {
        domain.fail('El saldo total CxP no puede ser menor que el saldo de mano de obra.');
      }
      balanceManoDeObra = reqDue;
    }
    balanceDuePesos = reqDue;
  } else {
    balanceDuePesos = Math.max(0, otherDue + balanceManoDeObra);
  }
  const balanceDueGrams = domain.own(req.body, 'balanceDueGrams')
    ? round2(domain.number(req.body.balanceDueGrams, 'Saldo en gramos', { min: 0 }))
    : (Number(sup.balanceDueGrams) || 0);
  const creditBalancePesos = domain.own(req.body, 'creditBalancePesos')
    ? domain.money(domain.number(req.body.creditBalancePesos, 'Saldo a favor', { min: 0 }))
    : (Number(sup.creditBalancePesos) || 0);

  if (creditBalancePesos > 0 && balanceDuePesos > 0) {
    domain.fail('Un proveedor no puede tener deuda CxP y saldo a favor simultáneamente.');
  }

  sup.puroInHandsGrams = puroInHandsGrams;
  sup.balanceManoDeObra = balanceManoDeObra;
  sup.balanceDuePesos = balanceDuePesos;
  sup.balanceDueGrams = balanceDueGrams;
  sup.creditBalancePesos = creditBalancePesos;

  await writeDB(db);
  res.json({ success: true, supplier: sup, message: 'Saldos del proveedor / taller actualizados correctamente.' });
}));

app.delete('/api/suppliers/:id', asyncRoute(async (req,res) => {
  const db = await getDB();
  const supplier = db.suppliers.find(s => s.id === req.params.id);
  if (!supplier) return res.status(404).json({ success: false, message: 'Proveedor no encontrado' });

  const owesMoney = (Number(supplier.balanceDuePesos) || 0) > 0 || (Number(supplier.balanceManoDeObra) || 0) > 0;
  const hasCredit = (Number(supplier.creditBalancePesos) || 0) > 0;
  const holdsGold = (Number(supplier.puroInHandsGrams) || 0) > 0;
  if (owesMoney || hasCredit || holdsGold) {
    return res.status(400).json({
      success: false,
      message: `No se puede eliminar el taller/proveedor "${supplier.name}" porque tiene saldos pendientes ($${(Number(supplier.balanceDuePesos) || 0).toLocaleString('es-CO')}), saldo a favor ($${(Number(supplier.creditBalancePesos) || 0).toLocaleString('es-CO')}) o ${Number(supplier.puroInHandsGrams) || 0}g de oro puro en su poder.`
    });
  }

  if(db.puro24k.deliveries.some(delivery=>delivery.supplierId===req.params.id)||db.puro24k.purchases.some(purchase=>purchase.supplierId===req.params.id)||db.payments.some(payment=>payment.entityId===req.params.id)) domain.fail('El proveedor tiene historial y debe conservarse.');
  db.suppliers = db.suppliers.filter(s => s.id !== req.params.id);
  await writeDB(db);
  res.json({ success: true, message: `Proveedor / Taller "${supplier.name}" eliminado correctamente` });
}));

// 7. Orders / Despacho Mayorista (Precio acordado negociado en caliente al vender)
app.get('/api/orders', (req, res) => {
  const db = readDB();
  res.json({ success: true, orders: db.orders || [] });
});

app.post('/api/orders', asyncRoute(async (req,res) => {
  return business.order(req,res);
}));

function restoreOrderItemsToInventory(db, order) {
  let restoredGrams = 0;
  if (!Array.isArray(db.items)) db.items = [];
  (order.items || []).forEach(line => {
    const item = db.items.find(i => i.id === line.itemId);
    const qty = Number(line.weightGrams) || 0;
    if (item) {
      item.weightGrams = round2((Number(item.weightGrams) || 0) + qty);
      restoredGrams += qty;
    } else if (qty > 0) {
      const baseCode = String(line.code || '').trim() || `REV-${Date.now().toString().slice(-5)}`;
      let uniqueCode = baseCode;
      let suffix = 1;
      while (db.items.some(i => i.code === uniqueCode)) {
        uniqueCode = `${baseCode}-REV${suffix > 1 ? suffix : ''}`;
        suffix++;
      }
      db.items.unshift({
        id: line.itemId || ('item-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7)),
        code: uniqueCode,
        name: line.name || 'Lote Restaurado',
        category: line.category || 'nacional',
        subcategory: line.subcategory || 'Cadenas',
        purity: '18K (750)',
        origin: line.category === 'italiano' ? 'Vicenza, Italia' : 'Medellín, Colombia',
        weightGrams: round2(qty),
        costPerGram: Math.max(0, Number(line.costPerGram) || 0),
        ...(line.manoDeObraPerGram !== undefined ? { manoDeObraPerGram: Number(line.manoDeObraPerGram) || 0 } : {}),
        description: `Restaurado automáticamente al modificar/reversar ${order.remisionNumber || order.id}`,
        status: 'activo',
        dateAdded: domain.dateKey()
      });
      restoredGrams += qty;
    }
  });
  return round2(restoredGrams);
}

app.put('/api/orders/:id', asyncRoute(async (req, res) => {
  const db = await getDB();
  const orderIdx = (db.orders || []).findIndex(o => o.id === req.params.id);
  if (orderIdx === -1) {
    return res.status(404).json({ success: false, message: 'Remisión / despacho no encontrado.' });
  }

  const existing = db.orders[orderIdx];
  const oldClient = (db.clients || []).find(c => c.id === existing.clientId);
  const newClientId = req.body.clientId ?? existing.clientId;
  const newClient = (db.clients || []).find(c => c.id === newClientId);
  if (!newClient || (newClient.status === 'inactivo' && newClient.id !== existing.clientId)) {
    domain.fail('Cliente mayorista no disponible.');
  }

  const oldCredit = Number(existing.paymentDetail?.creditAmount ?? (existing.paymentType === 'Credito' ? existing.totalAmount : 0)) || 0;
  const oldScrapGrams = Number(existing.paymentDetail?.scrapGoldGrams) || 0;
  const oldPuroGrams = Number(existing.paymentDetail?.puroGoldGrams) || 0;
  const prevLineMap = new Map();
  (existing.items || []).forEach(line => {
    if (line.itemId && !prevLineMap.has(line.itemId)) prevLineMap.set(line.itemId, line);
  });

  // Roll back old dispatched weights in working snapshot before validating new weights
  restoreOrderItemsToInventory(db, existing);

  const rawItems = req.body.items !== undefined ? req.body.items : existing.items;
  if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > 500) {
    domain.fail('Agrega entre 1 y 500 pesadas a la remisión.');
  }

  const requested = new Map();
  let lineTotalAmount = 0, totalCostAmount = 0, totalGrams = 0;
  const items = rawItems.map(line => {
    domain.object(line, 'Pesada');
    const item = db.items.find(i => i.id === line.itemId);
    if (!item || (item.status === 'inactivo' && !prevLineMap.has(item.id))) {
      domain.fail('Uno de los lotes ya no está disponible.');
    }
    const prevLine = prevLineMap.get(item.id);
    const weight = domain.grams(line.weightGrams, 'Peso despachado');
    const pricePerGram = domain.number(line.pricePerGram, 'Precio por gramo', { positive: true });
    const costPerGram = (prevLine && Number.isFinite(Number(prevLine.costPerGram)) && Number(prevLine.costPerGram) >= 0)
      ? Number(prevLine.costPerGram)
      : domain.number(item.costPerGram, 'Costo del lote');
    const moPerGram = prevLine && prevLine.manoDeObraPerGram !== undefined
      ? Number(prevLine.manoDeObraPerGram) || 0
      : (item.manoDeObraPerGram !== undefined ? Number(item.manoDeObraPerGram) || 0 : undefined);

    requested.set(item.id, (requested.get(item.id) || 0) + weight);
    if (requested.get(item.id) > Number(item.weightGrams) + 1e-8) {
      domain.fail(`Existencias insuficientes para ${item.code || item.name}.`);
    }

    const subtotal = domain.money(weight * pricePerGram);
    lineTotalAmount += subtotal;
    totalCostAmount += domain.money(weight * costPerGram);
    totalGrams += weight;

    return {
      itemId: item.id,
      code: item.code,
      name: item.name,
      category: item.category,
      weightGrams: weight,
      costPerGram,
      ...(moPerGram !== undefined ? { manoDeObraPerGram: moPerGram } : {}),
      pricePerGram,
      subtotal,
      marginPerGram: pricePerGram - costPerGram
    };
  });

  if (lineTotalAmount <= 0 || !Number.isSafeInteger(lineTotalAmount)) {
    domain.fail('El total de la remisión no es válido.');
  }

  const averages = calculateAverages(db);
  const rawSettlementMode = req.body.settlementMode !== undefined
    ? (req.body.settlementMode === 'puro_mo' ? 'puro_mo' : 'normal')
    : (existing.settlementMode === 'puro_mo' ? 'puro_mo' : 'normal');
  let detail;
  if (req.body.paymentDetail !== undefined) {
    detail = domain.object(req.body.paymentDetail, 'Liquidación');
  } else {
    detail = { ...(existing.paymentDetail || {}) };
    delete detail.creditAmount;
    if (rawSettlementMode === 'normal' && existing.settlementMode === 'puro_mo') {
      detail.puroGoldGrams = 0;
      detail.puroGoldRate = 0;
      detail.puroGoldAmount = 0;
      detail.manoDeObraChargeRate = 0;
      detail.manoDeObraChargeAmount = 0;
    }
  }
  const settlement = domain.resolveOrderSettlement({
    db,
    averages,
    settlementMode: rawSettlementMode,
    detail,
    lineTotalAmount,
    totalGrams: round2(totalGrams),
    strictCreditMatch: Boolean(req.body.paymentDetail && domain.own(req.body.paymentDetail, 'creditAmount'))
  });
  const { settlementMode, totalAmount, paymentType, paymentDetail } = settlement;
  const { scrapGoldGrams, puroGoldGrams, creditAmount } = paymentDetail;

  const retalDelta = round2(scrapGoldGrams - oldScrapGrams);
  if (retalDelta < 0 && domain.retalStock(db) + retalDelta < -1e-8) {
    domain.fail('No se puede reducir el retal recibido porque parte de ese metal ya fue utilizado en un pago a proveedor.');
  }

  const puroDelta = round2(puroGoldGrams - oldPuroGrams);
  if (puroDelta < 0 && round2((Number(db.puro24k?.stockGrams) || 0) + puroDelta) < -1e-8) {
    domain.fail('No se puede reducir el Oro Puro 24K recibido porque parte de ese metal ya fue entregado a un taller.');
  }

  if (creditAmount > 0 && !(averages.promedioNacional > 0)) {
    domain.fail('Define la tarifa nacional para calcular el equivalente de la cartera.');
  }

  const creditLimit = domain.number(newClient.creditLimitPesos, 'Cupo del cliente', { fallback: 0 });
  const oldClientCreditApplied = Number(existing.clientCreditApplied) || 0;
  let nextClientDebt = null;
  let oldClientNextDebt = null;
  let nextOldClientCredit = null;
  let nextNewClientCredit = null;
  let finalClientCreditApplied = 0;
  let finalNetCredit = creditAmount;
  if (oldClient && newClient.id === oldClient.id) {
    const availCredit = domain.money((Number(oldClient.creditBalancePesos) || 0) + oldClientCreditApplied);
    finalClientCreditApplied = Math.min(availCredit, creditAmount);
    finalNetCredit = domain.money(creditAmount - finalClientCreditApplied);
    const nextDebt = domain.money((Number(oldClient.currentDebtPesos) || 0) - oldCredit + finalNetCredit);
    if (nextDebt < 0) {
      domain.fail('El nuevo saldo a crédito deja la cartera del cliente negativa porque ya tiene abonos aplicados. Reversa primero el abono o ajusta el pago.');
    }
    if (finalNetCredit > oldCredit && nextDebt > creditLimit) {
      domain.fail('El nuevo saldo a crédito supera el cupo disponible del cliente.');
    }
    nextClientDebt = nextDebt;
    nextNewClientCredit = domain.money(availCredit - finalClientCreditApplied);
  } else {
    if (oldClient) {
      if (oldCredit > 0) {
        const oldDebt = Number(oldClient.currentDebtPesos) || 0;
        if (oldCredit > oldDebt + 1e-6) {
          domain.fail('Esta remisión ya tiene abonos aplicados en el cliente anterior; reversa primero los abonos antes de cambiar de cliente.');
        }
        oldClientNextDebt = domain.money(Math.max(0, oldDebt - oldCredit));
      }
      if (oldClientCreditApplied > 0) {
        nextOldClientCredit = domain.money((Number(oldClient.creditBalancePesos) || 0) + oldClientCreditApplied);
      }
    }
    const availNewCredit = Number(newClient.creditBalancePesos) || 0;
    finalClientCreditApplied = Math.min(availNewCredit, creditAmount);
    finalNetCredit = domain.money(creditAmount - finalClientCreditApplied);
    const newNextDebt = domain.money((Number(newClient.currentDebtPesos) || 0) + finalNetCredit);
    if (finalNetCredit > 0 && newNextDebt > creditLimit) {
      domain.fail('El saldo a crédito supera el cupo disponible del nuevo cliente.');
    }
    nextClientDebt = newNextDebt;
    nextNewClientCredit = domain.money(availNewCredit - finalClientCreditApplied);
  }

  // Apply inventory, vault and client mutations only after all validations pass
  for (const [itemId, weight] of requested) {
    const item = db.items.find(i => i.id === itemId);
    item.weightGrams = round2(item.weightGrams - weight);
  }
  if (puroDelta !== 0) {
    if (!db.puro24k) db.puro24k = { stockGrams: 0, purchases: [], deliveries: [] };
    db.puro24k.stockGrams = round2(Math.max(0, (Number(db.puro24k.stockGrams) || 0) + puroDelta));
  }
  if (oldClient && newClient.id !== oldClient.id) {
    if (oldClientNextDebt !== null) {
      oldClient.currentDebtPesos = oldClientNextDebt;
    }
    if (nextOldClientCredit !== null) {
      const remDebt = Number(oldClient.currentDebtPesos) || 0;
      const applied = Math.min(remDebt, nextOldClientCredit);
      oldClient.currentDebtPesos = domain.money(remDebt - applied);
      oldClient.creditBalancePesos = domain.money(nextOldClientCredit - applied);
    }
    oldClient.currentDebtGrams = averages.promedioNacional > 0 ? round2((Number(oldClient.currentDebtPesos) || 0) / averages.promedioNacional) : 0;
  }
  newClient.currentDebtPesos = nextClientDebt;
  newClient.currentDebtGrams = averages.promedioNacional > 0 ? round2(nextClientDebt / averages.promedioNacional) : 0;
  newClient.creditBalancePesos = nextNewClientCredit;

  const finalPaymentDetail = finalClientCreditApplied > 0
    ? { ...paymentDetail, creditAmount: finalNetCredit }
    : paymentDetail;
  const finalPaymentType = (finalClientCreditApplied > 0 && finalNetCredit === 0 && paymentType === 'Credito')
    ? 'Contado'
    : (finalClientCreditApplied > 0 && finalNetCredit < totalAmount && paymentType === 'Credito' ? 'Mixto' : paymentType);

  db.orders[orderIdx] = {
    ...existing,
    id: existing.id,
    remisionNumber: existing.remisionNumber,
    date: existing.date,
    clientId: newClient.id,
    clientName: newClient.tradeName || newClient.name,
    items,
    totalGrams: round2(totalGrams),
    totalCostAmount,
    totalAmount,
    grossMargin: totalAmount - totalCostAmount,
    paymentType: finalPaymentType,
    settlementMode,
    paymentDetail: finalPaymentDetail,
    clientCreditApplied: finalClientCreditApplied,
    status: finalNetCredit === 0 ? 'Pagado' : (finalNetCredit === totalAmount ? 'Pendiente' : 'Parcial'),
    outstandingAmount: finalNetCredit,
    notes: req.body.notes !== undefined ? domain.text(req.body.notes, 'Notas') : (existing.notes || '')
  };

  db.payments = (db.payments || []).filter(p => !(domain.isDispatchRetal(p) && (p.reference === `RETAL-DESPACHO-${existing.remisionNumber}` || p.orderId === existing.id)));

  if (oldClient) domain.refreshOrderBalances(db, oldClient.id);
  if (newClient.id !== oldClient?.id) domain.refreshOrderBalances(db, newClient.id);

  await writeDB(db);
  res.json({
    success: true,
    order: db.orders[orderIdx],
    message: `Remisión ${existing.remisionNumber || existing.id} actualizada correctamente.`
  });
}));

app.delete('/api/orders/:id', asyncRoute(async (req, res) => {
  const db = await getDB();
  const order = (db.orders || []).find(o => o.id === req.params.id);
  if (!order) {
    return res.status(404).json({ success: false, message: 'Remisión / despacho no encontrado.' });
  }

  const scrapGrams = Number(order.paymentDetail?.scrapGoldGrams) || 0;
  if (scrapGrams > 0 && domain.retalStock(db) - scrapGrams < -1e-8) {
    domain.fail('No se puede reversar esta venta porque el retal 18K recibido ya fue utilizado en un pago a proveedor. Reversa primero el pago CxP.');
  }

  const puroGrams = Number(order.paymentDetail?.puroGoldGrams) || 0;
  if (puroGrams > 0 && round2((Number(db.puro24k?.stockGrams) || 0) - puroGrams) < -1e-8) {
    domain.fail('No se puede reversar esta venta porque el Oro Puro 24K recibido ya fue entregado a un taller. Reversa primero la entrega al taller.');
  }

  const client = (db.clients || []).find(c => c.id === order.clientId);
  const creditAmount = Number(order.paymentDetail?.creditAmount ?? (order.paymentType === 'Credito' ? order.totalAmount : 0)) || 0;
  if (creditAmount > 0 && client) {
    const currentDebt = Number(client.currentDebtPesos) || 0;
    if (creditAmount > currentDebt + 1e-6) {
      domain.fail('Este despacho ya tiene abonos aplicados en cartera CxC (la deuda actual es menor al crédito otorgado). Reversa primero los abonos del cliente.');
    }
  }

  const restoredGrams = restoreOrderItemsToInventory(db, order);
  if (puroGrams > 0 && db.puro24k) {
    db.puro24k.stockGrams = round2(Math.max(0, (Number(db.puro24k.stockGrams) || 0) - puroGrams));
  }

  if (client) {
    const averages = calculateAverages(db);
    if (creditAmount > 0) {
      client.currentDebtPesos = domain.money(Math.max(0, (Number(client.currentDebtPesos) || 0) - creditAmount));
    }
    const restoredClientCredit = Number(order.clientCreditApplied) || 0;
    if (restoredClientCredit > 0) {
      const totalCredit = domain.money((Number(client.creditBalancePesos) || 0) + restoredClientCredit);
      const remDebt = Number(client.currentDebtPesos) || 0;
      const appliedToDebt = Math.min(remDebt, totalCredit);
      client.currentDebtPesos = domain.money(remDebt - appliedToDebt);
      client.creditBalancePesos = domain.money(totalCredit - appliedToDebt);
    }
    client.currentDebtGrams = averages.promedioNacional > 0 ? round2((Number(client.currentDebtPesos) || 0) / averages.promedioNacional) : 0;
  }

  db.orders = (db.orders || []).filter(o => o.id !== order.id);
  db.payments = (db.payments || []).filter(p => !(domain.isDispatchRetal(p) && (p.reference === `RETAL-DESPACHO-${order.remisionNumber}` || p.orderId === order.id)));

  if (client) {
    domain.refreshOrderBalances(db, client.id);
  }

  await writeDB(db);
  res.json({
    success: true,
    restoredGrams: round2(restoredGrams),
    creditReverted: creditAmount,
    puroReverted: round2(puroGrams),
    message: `Despacho ${order.remisionNumber || order.id} reversado correctamente. Se devolvieron ${round2(restoredGrams).toFixed(2)} g al inventario${puroGrams > 0 ? ` y se descontaron ${round2(puroGrams).toFixed(2)} g de Puro 24K de bóveda` : ''}.`
  });
}));

// 8. Payments / Abonos (Cartera CxC y CxP)
app.get('/api/payments', (req, res) => {
  const db = readDB();
  res.json({ success: true, payments: db.payments || [] });
});

app.post('/api/payments', asyncRoute(async (req,res) => {
  return business.payment(req,res);
}));

app.delete('/api/payments/:id', asyncRoute(async (req, res) => {
  const db = await getDB();
  const payment = (db.payments || []).find(p => p.id === req.params.id);
  if (!payment) {
    return res.status(404).json({ success: false, message: 'Pago o abono no encontrado.' });
  }

  if (domain.isDispatchRetal(payment)) {
    domain.fail('Este registro de retal pertenece a un despacho; reversa la venta o remisión correspondiente.');
  }

  const totalCredited = Number(payment.totalCredited) || domain.money((Number(payment.amountPesos) || 0) + (Number(payment.scrapGoldEquivalent) || 0));
  const scrapGrams = Number(payment.scrapGoldGrams ?? payment.scrapGrams) || 0;
  const averages = calculateAverages(db);

  if (payment.type === 'abono_cxc') {
    if (scrapGrams > 0 && domain.retalStock(db) - scrapGrams < -1e-8) {
      domain.fail('No se puede reversar este abono porque el retal 18K recibido ya fue utilizado en un pago a proveedor. Reversa primero el pago CxP.');
    }
    db.payments = (db.payments || []).filter(p => p.id !== payment.id);
    const client = (db.clients || []).find(c => c.id === payment.entityId);
    if (client) {
      const availCredit = Number(client.creditBalancePesos) || 0;
      const fromCredit = Math.min(availCredit, totalCredited);
      const toDebt = domain.money(totalCredited - fromCredit);
      client.creditBalancePesos = domain.money(availCredit - fromCredit);
      client.currentDebtPesos = domain.money((Number(client.currentDebtPesos) || 0) + toDebt);
      client.currentDebtGrams = averages.promedioNacional > 0 ? round2(client.currentDebtPesos / averages.promedioNacional) : 0;
      const remainingClientPayments = (db.payments || [])
        .filter(p => p.type === 'abono_cxc' && p.entityId === client.id && !domain.isDispatchRetal(p))
        .sort((a, b) => new Date(b.date) - new Date(a.date));
      client.lastPaymentDate = remainingClientPayments.length ? domain.dateKey(remainingClientPayments[0].date) : null;
      domain.refreshOrderBalances(db, client.id);
    }
  } else if (payment.type === 'pago_cxp') {
    db.payments = (db.payments || []).filter(p => p.id !== payment.id);
    const supplier = (db.suppliers || []).find(s => s.id === payment.entityId);
    if (supplier) {
      const availCredit = Number(supplier.creditBalancePesos) || 0;
      const fromCredit = Math.min(availCredit, totalCredited);
      const toDebt = domain.money(totalCredited - fromCredit);
      supplier.creditBalancePesos = domain.money(availCredit - fromCredit);

      const oldDebt = domain.supplierDebt(supplier);
      const newDebt = domain.money(oldDebt + toDebt);
      const cat = (supplier.category || '').toLowerCase();
      const isWorkshop = cat.includes('taller') || cat.includes('nacional') || (db.puro24k?.deliveries || []).some(d => d.supplierId === supplier.id && d.type === 'recepcion_prenda');
      const consumedFromThisCredit = Math.max(0, (Number(payment.creditAdded) || 0) - fromCredit);

      if (typeof payment.manoDeObraReduced === 'number' && Number.isFinite(payment.manoDeObraReduced)) {
        const moToRestore = (toDebt > 0 ? payment.manoDeObraReduced : 0) + (isWorkshop ? consumedFromThisCredit : 0);
        supplier.balanceManoDeObra = Math.min(newDebt, domain.money((Number(supplier.balanceManoDeObra) || 0) + moToRestore));
      } else if (isWorkshop && toDebt > 0) {
        supplier.balanceManoDeObra = Math.min(newDebt, domain.money((Number(supplier.balanceManoDeObra) || 0) + toDebt));
      }
      supplier.balanceDuePesos = newDebt;
      supplier.balanceDueGrams = averages.promedioItaliano > 0 ? round2(supplier.balanceDuePesos / averages.promedioItaliano) : 0;
    }
  } else {
    domain.fail('Tipo de pago no soportado para reversión.');
  }

  await writeDB(db);
  res.json({
    success: true,
    message: payment.type === 'abono_cxc'
      ? `Abono CxC de ${payment.entityName || 'cliente'} reversado correctamente. Cartera restaurada.`
      : `Pago CxP a ${payment.entityName || 'proveedor'} reversado correctamente. Saldo CxP restaurado.`
  });
}));

// 9. Payment Methods Management (Transferencia, Efectivo, Crédito, Retal de Oro, etc.)
function ensurePaymentMethods(db) {
  if(!Array.isArray(db.paymentMethods)) db.paymentMethods=[];
  return db.paymentMethods;
}

function normalizeMethodKey(name) {
  return String(name || '').trim().toLowerCase();
}

const ALLOWED_PM_TYPES = new Set(['Transferencia', 'Efectivo', 'Credito', 'Retal Oro']);
const RESERVED_SYSTEM_METHOD_KEYS = new Set([
  'retal de oro 18k (pago en metal físico)',
  'oro puro 24k (pago en metal físico)',
  'crédito mayorista',
  'mixto'
]);

function classifyMethodKind(methodName, db) {
  const lower = normalizeMethodKey(methodName);
  if (!lower) return 'caja';
  const matched = (db?.paymentMethods || []).find(pm => normalizeMethodKey(pm.name) === lower);
  if (matched) {
    if (matched.type === 'Efectivo') return 'caja';
    if (matched.type === 'Transferencia') return 'banco';
    if (matched.type === 'Retal Oro') return 'metal';
    if (matched.type === 'Credito') return 'credito';
  }
  if (lower.includes('retal') || lower.includes('metal') || lower.includes('puro')) return 'metal';
  if (lower.includes('crédito') || lower.includes('credito')) return 'credito';
  if (lower.includes('efectivo') || lower.includes('caja')) return 'caja';
  return 'banco';
}

function resolvePaymentMoneyMethod(pay, db) {
  const raw = String(pay?.paymentMethod || '').trim();
  const key = normalizeMethodKey(raw);
  const registeredMonetary = (db?.paymentMethods || []).find(
    pm => normalizeMethodKey(pm.name) === key && (pm.type === 'Efectivo' || pm.type === 'Transferencia')
  );
  if (registeredMonetary) return registeredMonetary.name;
  return /retal|mixto/i.test(raw)
    ? 'Efectivo en Caja Bóveda Principal (COP)'
    : (raw || 'Efectivo en Caja Bóveda Principal (COP)');
}

function renameMethodAcrossDB(db, fromName, toName) {
  const fromClean = String(fromName || '').trim();
  const toClean = String(toName || '').trim();
  const fromKey = normalizeMethodKey(fromClean);
  let updatedOrders = 0;
  let updatedPayments = 0;
  let updatedMovements = 0;
  let updatedPurchases = 0;

  if (!fromKey || !toClean || fromClean === toClean) {
    return { updatedOrders, updatedPayments, updatedMovements, updatedPurchases, totalUpdated: 0 };
  }

  (db.orders || []).forEach(order => {
    const d = order.paymentDetail;
    if (!d) return;
    let changed = false;
    const effCashMethod = d.cashMethod || 'Efectivo en Caja Bóveda Principal (COP)';
    if ((Number(d.cash) > 0 && normalizeMethodKey(effCashMethod) === fromKey) || (d.cashMethod && normalizeMethodKey(d.cashMethod) === fromKey)) {
      d.cashMethod = toClean;
      changed = true;
    }
    const effTransMethod = d.transferMethod || 'Bancolombia Cuenta Corriente';
    if ((Number(d.transfer) > 0 && normalizeMethodKey(effTransMethod) === fromKey) || (d.transferMethod && normalizeMethodKey(d.transferMethod) === fromKey)) {
      d.transferMethod = toClean;
      changed = true;
    }
    if (changed) updatedOrders++;
  });

  (db.payments || []).forEach(pay => {
    if (domain.isDispatchRetal(pay) || !['abono_cxc', 'pago_cxp'].includes(pay.type)) return;
    const cash = Number(pay.amountPesos) || 0;
    const resolved = resolvePaymentMoneyMethod(pay, db);
    if (cash > 0 && normalizeMethodKey(resolved) === fromKey) {
      pay.paymentMethod = toClean;
      updatedPayments++;
    } else if (pay.paymentMethod && normalizeMethodKey(pay.paymentMethod) === fromKey) {
      pay.paymentMethod = toClean;
      updatedPayments++;
    }
  });

  (db.cashMovements || []).forEach(mov => {
    const resolved = mov.method || mov.paymentMethod || 'Efectivo en Caja Bóveda Principal (COP)';
    if (normalizeMethodKey(resolved) === fromKey) {
      mov.method = toClean;
      mov.paymentMethod = toClean;
      updatedMovements++;
    }
  });

  ((db.puro24k && db.puro24k.purchases) || []).forEach(pur => {
    const resolved = pur.paymentMethod || 'Transferencia Bancaria';
    if (normalizeMethodKey(resolved) === fromKey) {
      pur.paymentMethod = toClean;
      updatedPurchases++;
    }
  });

  return {
    updatedOrders,
    updatedPayments,
    updatedMovements,
    updatedPurchases,
    totalUpdated: updatedOrders + updatedPayments + updatedMovements + updatedPurchases
  };
}

function computePaymentMethodSummaries(db, period = 'todos', startDate, endDate) {
  const allLedger = compileCashLedger(db);
  const filtered = domain.filterPeriod(allLedger, period, startDate, endDate);
  const byKey = new Map();

  filtered.forEach(item => {
    if (item.type !== 'ingreso' && item.type !== 'egreso') return;
    const methodName = String(item.method || 'Otros').trim() || 'Otros';
    const key = normalizeMethodKey(methodName);
    if (!byKey.has(key)) {
      byKey.set(key, { name: methodName, totalIn: 0, totalOut: 0, balance: 0, txCount: 0, lastDate: null });
    }
    const acc = byKey.get(key);
    const amt = Number(item.amount) || 0;
    if (item.type === 'ingreso') {
      acc.totalIn += amt;
      acc.balance += amt;
    } else {
      acc.totalOut += amt;
      acc.balance -= amt;
    }
    acc.txCount++;
    if (item.date && (!acc.lastDate || new Date(item.date) > new Date(acc.lastDate))) {
      acc.lastDate = item.date;
    }
  });

  const registeredKeys = new Set();
  const enrichedMethods = ensurePaymentMethods(db).map(pm => {
    const key = normalizeMethodKey(pm.name);
    registeredKeys.add(key);
    const agg = byKey.get(key) || { totalIn: 0, totalOut: 0, balance: 0, txCount: 0, lastDate: null };
    return {
      ...pm,
      stats: {
        totalIn: agg.totalIn,
        totalOut: agg.totalOut,
        balance: agg.balance,
        txCount: agg.txCount,
        lastDate: agg.lastDate
      }
    };
  });

  const unregisteredMethods = [];
  let totalIn = 0;
  let totalOut = 0;
  let totalBalance = 0;

  byKey.forEach((agg, key) => {
    const kind = classifyMethodKind(agg.name, db);
    if (kind === 'caja' || kind === 'banco') {
      totalIn += agg.totalIn;
      totalOut += agg.totalOut;
      totalBalance += agg.balance;
      if (!registeredKeys.has(key)) {
        unregisteredMethods.push({
          name: agg.name,
          inferredType: kind === 'caja' ? 'Efectivo' : 'Transferencia',
          stats: {
            totalIn: agg.totalIn,
            totalOut: agg.totalOut,
            balance: agg.balance,
            txCount: agg.txCount,
            lastDate: agg.lastDate
          }
        });
      }
    }
  });

  unregisteredMethods.sort((a, b) => Math.abs(b.stats.balance) - Math.abs(a.stats.balance));

  return {
    paymentMethods: enrichedMethods,
    unregisteredMethods,
    totals: { totalIn, totalOut, totalBalance }
  };
}

app.get('/api/payment-methods', asyncRoute(async (req,res) => {
  const db = await getDB();
  ensurePaymentMethods(db);
  const perms = req.user?.role === 'superadmin' ? null : (db.roles?.[req.user?.role]?.permissions || {});
  const canViewSummary = req.user?.role === 'superadmin'
    || perms?.['metodos-pago']?.canView === true
    || perms?.['cuadre-caja']?.canView === true;
  if (!canViewSummary) {
    return res.json({ success: true, paymentMethods: ensurePaymentMethods(db) });
  }
  const { period = 'todos', startDate, endDate } = req.query;
  const summary = computePaymentMethodSummaries(db, period, startDate, endDate);
  res.json({ success: true, ...summary });
}));

app.get('/api/payment-methods/ledger', asyncRoute(async (req, res) => {
  const db = await getDB();
  const method = String(req.query.method || '').trim();
  if (!method) return res.status(400).json({ success: false, message: 'Especifica el medio de pago a consultar.' });
  const { period = 'todos', startDate, endDate } = req.query;
  const key = normalizeMethodKey(method);
  const allLedger = compileCashLedger(db);
  const filtered = domain.filterPeriod(allLedger, period, startDate, endDate)
    .filter(item => item.type !== 'credito_otorgado' && normalizeMethodKey(item.method) === key);

  const summary = {
    totalIn: filtered.filter(i => i.type === 'ingreso').reduce((s, i) => s + (Number(i.amount) || 0), 0),
    totalOut: filtered.filter(i => i.type === 'egreso').reduce((s, i) => s + (Number(i.amount) || 0), 0),
    balance: 0,
    txCount: filtered.length
  };
  summary.balance = summary.totalIn - summary.totalOut;

  res.json({ success: true, method, summary, items: [...filtered].reverse() });
}));

app.post('/api/payment-methods/reassign', asyncRoute(async (req, res) => {
  const db = await getDB();
  ensurePaymentMethods(db);
  const fromName = domain.text(req.body.fromName, 'Medio origen', { required: true });
  const toName = domain.text(req.body.toName, 'Medio destino', { required: true });
  const registerIfMissing = req.body.registerIfMissing === true;
  const targetKey = normalizeMethodKey(toName);

  const fromKind = classifyMethodKind(fromName, db);
  if (fromKind === 'metal' || fromKind === 'credito') {
    return res.status(400).json({ success: false, message: 'No se pueden reasignar movimientos de cuentas de metal físico o crédito.' });
  }
  if (RESERVED_SYSTEM_METHOD_KEYS.has(targetKey)) {
    return res.status(400).json({ success: false, message: `El nombre "${toName}" está reservado por el sistema.` });
  }

  const existingTarget = db.paymentMethods.find(pm => normalizeMethodKey(pm.name) === targetKey);
  if (registerIfMissing) {
    if (req.body.type !== undefined && !['Efectivo', 'Transferencia'].includes(req.body.type)) {
      return res.status(400).json({ success: false, message: 'Solo se pueden registrar medios monetarios de tipo Efectivo o Transferencia.' });
    }
    if (existingTarget && !['Efectivo', 'Transferencia'].includes(existingTarget.type)) {
      return res.status(400).json({ success: false, message: `El método destino "${existingTarget.name}" no es una cuenta monetaria (Efectivo/Transferencia).` });
    }
  } else {
    if (!existingTarget || !['Efectivo', 'Transferencia'].includes(existingTarget.type)) {
      return res.status(400).json({ success: false, message: 'Selecciona una cuenta de Efectivo o Transferencia existente para unificar los movimientos.' });
    }
  }

  const canonicalToName = existingTarget ? existingTarget.name : toName;
  const reassignment = renameMethodAcrossDB(db, fromName, canonicalToName);

  if (registerIfMissing && !existingTarget) {
    const inferredKind = classifyMethodKind(canonicalToName, db);
    const chosenType = ['Transferencia', 'Efectivo'].includes(req.body.type)
      ? req.body.type
      : (inferredKind === 'caja' ? 'Efectivo' : 'Transferencia');
    db.paymentMethods.push({
      id: 'pm-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
      name: canonicalToName,
      type: chosenType,
      bank: domain.text(req.body.bank, 'Entidad', { fallback: '' }),
      accountType: chosenType === 'Transferencia' ? 'Corriente' : '',
      accountNumber: '',
      accountHolder: chosenType === 'Efectivo' ? 'Caja Central' : '',
      documentId: '',
      creditDays: 0,
      surchargePercent: 0,
      cashLocation: chosenType === 'Efectivo' ? 'Caja Central' : '',
      currency: 'COP',
      instructions: '',
      status: 'activo',
      isDefault: false
    });
  }

  await writeDB(db);
  const summary = computePaymentMethodSummaries(db, 'todos');
  res.json({
    success: true,
    reassignment,
    ...summary,
    message: `Movimientos actualizados de "${fromName}" a "${canonicalToName}" (${reassignment.totalUpdated} registro(s)).`
  });
}));

app.post('/api/payment-methods', asyncRoute(async (req,res) => {
  const db = await getDB();
  ensurePaymentMethods(db);

  const {
    name,
    type,
    bank,
    accountType,
    accountNumber,
    accountHolder,
    documentId,
    creditDays,
    surchargePercent,
    cashLocation,
    currency,
    instructions,
    status,
    isDefault
  } = req.body;

  if (!name || !name.trim()) {
    return res.status(400).json({ success: false, message: 'El nombre del método de pago es obligatorio.' });
  }

  const cleanName = name.trim();
  const cleanKey = normalizeMethodKey(cleanName);
  if (RESERVED_SYSTEM_METHOD_KEYS.has(cleanKey)) {
    return res.status(400).json({ success: false, message: `El nombre "${cleanName}" está reservado por el sistema.` });
  }
  const cleanType = type || 'Transferencia';
  if (!ALLOWED_PM_TYPES.has(cleanType)) {
    return res.status(400).json({ success: false, message: 'Tipo de método de pago inválido.' });
  }
  if (db.paymentMethods.some(m => normalizeMethodKey(m.name) === cleanKey)) {
    return res.status(400).json({ success: false, message: `Ya existe un método de pago llamado "${cleanName}".` });
  }

  const newMethod = {
    id: 'pm-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
    name: cleanName,
    type: cleanType,
    bank: bank || '',
    accountType: accountType || '',
    accountNumber: accountNumber || '',
    accountHolder: accountHolder || '',
    documentId: documentId || '',
    creditDays: Number(creditDays) || 0,
    surchargePercent: Number(surchargePercent) || 0,
    cashLocation: cashLocation || '',
    currency: currency || 'COP',
    instructions: instructions || '',
    status: status || 'activo',
    isDefault: Boolean(isDefault)
  };

  if (newMethod.isDefault) {
    db.paymentMethods.forEach(m => {
      if (m.type === newMethod.type) m.isDefault = false;
    });
  }

  db.paymentMethods.push(newMethod);
  await writeDB(db);

  res.status(201).json({ success: true, paymentMethod: newMethod, message: 'Método de pago registrado exitosamente.' });
}));

app.put('/api/payment-methods/:id', asyncRoute(async (req,res) => {
  req.body=Object.fromEntries(Object.entries(req.body).filter(([key])=>["name","type","bank","accountType","accountNumber","accountHolder","documentId","creditDays","surchargePercent","cashLocation","currency","instructions","status","isDefault"].includes(key)));
  const db = await getDB();
  ensurePaymentMethods(db);

  const idx = db.paymentMethods.findIndex(m => m.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ success: false, message: 'Método de pago no encontrado.' });
  }

  const existing = db.paymentMethods[idx];
  const nextName = req.body.name !== undefined ? String(req.body.name || '').trim() : existing.name;
  const nextKey = normalizeMethodKey(nextName);
  if (!nextName) {
    return res.status(400).json({ success: false, message: 'El nombre del método de pago es obligatorio.' });
  }
  if (RESERVED_SYSTEM_METHOD_KEYS.has(nextKey)) {
    return res.status(400).json({ success: false, message: `El nombre "${nextName}" está reservado por el sistema.` });
  }
  if (db.paymentMethods.some(m => m.id !== req.params.id && normalizeMethodKey(m.name) === nextKey)) {
    return res.status(400).json({ success: false, message: `Ya existe otro método de pago llamado "${nextName}".` });
  }

  const nextType = req.body.type !== undefined ? req.body.type : existing.type;
  if (!ALLOWED_PM_TYPES.has(nextType)) {
    return res.status(400).json({ success: false, message: 'Tipo de método de pago inválido.' });
  }
  if (nextType !== existing.type && (nextType === 'Credito' || nextType === 'Retal Oro')) {
    const existingKey = normalizeMethodKey(existing.name);
    const txCount = compileCashLedger(db).filter(item => item.type !== 'credito_otorgado' && normalizeMethodKey(item.method) === existingKey).length;
    if (txCount > 0) {
      return res.status(400).json({
        success: false,
        message: `No puedes cambiar el tipo de "${existing.name}" a "${nextType}" porque tiene ${txCount} movimiento(s) monetario(s) registrado(s).`
      });
    }
  }

  const isDefault = req.body.isDefault !== undefined ? Boolean(req.body.isDefault) : existing.isDefault;

  if (isDefault) {
    db.paymentMethods.forEach(m => {
      if (m.id !== req.params.id && m.type === nextType) {
        m.isDefault = false;
      }
    });
  }

  const renamedMovements = nextName !== existing.name
    ? renameMethodAcrossDB(db, existing.name, nextName)
    : { totalUpdated: 0 };

  db.paymentMethods[idx] = {
    ...existing,
    ...req.body,
    id: existing.id,
    name: nextName,
    creditDays: req.body.creditDays !== undefined ? Number(req.body.creditDays) : existing.creditDays,
    surchargePercent: req.body.surchargePercent !== undefined ? Number(req.body.surchargePercent) : existing.surchargePercent,
    isDefault
  };

  await writeDB(db);
  res.json({
    success: true,
    paymentMethod: db.paymentMethods[idx],
    renamedMovements,
    message: renamedMovements.totalUpdated > 0
      ? `Método de pago actualizado y ${renamedMovements.totalUpdated} movimiento(s) histórico(s) renombrados.`
      : 'Método de pago actualizado exitosamente.'
  });
}));

app.patch('/api/payment-methods/:id/toggle', asyncRoute(async (req,res) => {
  const db = await getDB();
  ensurePaymentMethods(db);

  const method = db.paymentMethods.find(m => m.id === req.params.id);
  if (!method) {
    return res.status(404).json({ success: false, message: 'Método de pago no encontrado.' });
  }

  method.status = method.status === 'activo' ? 'inactivo' : 'activo';
  await writeDB(db);

  res.json({ success: true, paymentMethod: method, message: `Método ${method.name} marcado como ${method.status}.` });
}));

app.delete('/api/payment-methods/:id', asyncRoute(async (req,res) => {
  const db = await getDB();
  ensurePaymentMethods(db);

  const method = db.paymentMethods.find(m => m.id === req.params.id);
  if (!method) {
    return res.status(404).json({ success: false, message: 'Método de pago no encontrado.' });
  }

  const targetKey = normalizeMethodKey(method.name);
  const txCount = compileCashLedger(db).filter(item => item.type !== 'credito_otorgado' && normalizeMethodKey(item.method) === targetKey).length;
  if (txCount > 0) {
    return res.status(400).json({
      success: false,
      message: `No se puede eliminar "${method.name}" porque tiene ${txCount} movimiento(s) en el historial. Puedes editar su nombre, unificar sus movimientos o desactivarlo.`
    });
  }

  db.paymentMethods = db.paymentMethods.filter(m => m.id !== req.params.id);
  await writeDB(db);

  res.json({ success: true, message: `Método de pago "${method.name}" eliminado correctamente.` });
}));

// 10. Cuadre de Caja & Arqueo de Flujo de Fondos (Entradas, Salidas, Proveedores y Créditos)
function compileCashLedger(db) {
  const ledger = [];

  // Inflows from wholesale orders (Despachos)
  (db.orders || []).forEach(order => {
    const detail = order.paymentDetail || {};
    const clientName = order.clientName || 'Cliente Mayorista';

    // Cash portion
    if (detail.cash && Number(detail.cash) > 0) {
      ledger.push({
        id: `ord-cash-${order.id}`,
        sourceType: 'order',
        sourceId: order.id,
        date: order.date,
        type: 'ingreso',
        category: 'Venta Despacho (Efectivo)',
        entityType: 'cliente',
        entityName: clientName,
        method: detail.cashMethod || 'Efectivo en Caja Bóveda Principal (COP)',
        reference: order.remisionNumber || 'REM',
        description: `Cobro en efectivo por despacho mayorista ${order.remisionNumber || ''} (${order.totalGrams}g oro)`,
        amount: Number(detail.cash),
        scrapGrams: 0
      });
    }

    // Transfer portion
    if (detail.transfer && Number(detail.transfer) > 0) {
      ledger.push({
        id: `ord-transf-${order.id}`,
        sourceType: 'order',
        sourceId: order.id,
        date: order.date,
        type: 'ingreso',
        category: 'Venta Despacho (Transferencia)',
        entityType: 'cliente',
        entityName: clientName,
        method: detail.transferMethod || 'Bancolombia Cuenta Corriente',
        reference: order.remisionNumber || 'REM',
        description: `Transferencia bancaria recibida por despacho ${order.remisionNumber || ''} (${order.totalGrams}g oro)`,
        amount: Number(detail.transfer),
        scrapGrams: 0
      });
    }

    // Scrap gold / retal portion
    if (detail.scrapGoldAmount && Number(detail.scrapGoldAmount) > 0) {
      ledger.push({
        id: `ord-scrap-${order.id}`,
        sourceType: 'order',
        sourceId: order.id,
        date: order.date,
        type: 'ingreso',
        category: 'Venta Despacho (Retal 18K)',
        entityType: 'cliente',
        entityName: clientName,
        method: 'Retal de Oro 18K (Pago en Metal Físico)',
        reference: order.remisionNumber || 'REM',
        description: `Pago en retal de oro 18K recibido: ${detail.scrapGoldGrams || 0}g @ $${(detail.scrapGoldRate || 0).toLocaleString('es-CO')}/g en ${order.remisionNumber || ''}`,
        amount: Number(detail.scrapGoldAmount),
        scrapGrams: Number(detail.scrapGoldGrams) || 0
      });
    }

    // Oro Puro 24K received into Bóveda 24K
    if (detail.puroGoldAmount && Number(detail.puroGoldAmount) > 0) {
      ledger.push({
        id: `ord-puro-${order.id}`,
        sourceType: 'order',
        sourceId: order.id,
        date: order.date,
        type: 'ingreso',
        category: 'Venta Despacho (Oro Puro 24K → Bóveda)',
        entityType: 'cliente',
        entityName: clientName,
        method: 'Oro Puro 24K (Pago en Metal Físico)',
        reference: order.remisionNumber || 'REM',
        description: `Oro Puro 24K recibido (a Bóveda): ${detail.puroGoldGrams || 0}g @ $${(detail.puroGoldRate || 0).toLocaleString('es-CO')}/g en ${order.remisionNumber || ''}${Number(detail.manoDeObraChargeAmount) > 0 ? ` · M.O. cobrada: $${Number(detail.manoDeObraChargeAmount).toLocaleString('es-CO')}` : ''}`,
        amount: Number(detail.puroGoldAmount),
        scrapGrams: 0,
        puroGrams: Number(detail.puroGoldGrams) || 0
      });
    }

    // Credit granted (for tracking pending credits)
    if (detail.creditAmount && Number(detail.creditAmount) > 0) {
      ledger.push({
        id: `ord-cred-${order.id}`,
        sourceType: 'order',
        sourceId: order.id,
        date: order.date,
        type: 'credito_otorgado',
        category: 'Crédito Mayorista Otorgado',
        entityType: 'cliente',
        entityName: clientName,
        method: 'Crédito Mayorista',
        reference: order.remisionNumber || 'REM',
        description: `Despacho a crédito de ${order.totalGrams}g oro. Saldo cargado a cartera CxC.`,
        amount: Number(detail.creditAmount),
        scrapGrams: 0
      });
    }
  });

  // Split money and physical metal: a mixed payment is never all bank cash.
  (db.payments || []).filter(pay=>!domain.isDispatchRetal(pay)).forEach(pay=>{
    if(!['abono_cxc','pago_cxp'].includes(pay.type)) return;
    const received=pay.type==='abono_cxc';
    const creditAdded = Number(pay.creditAdded) || 0;
    const debtReduced = Number(pay.debtReduced) || 0;
    const defaultDesc = creditAdded > 0
      ? `${received ? 'Abono CxC' : 'Pago CxP'} ($${debtReduced.toLocaleString('es-CO')} ${received ? 'cartera' : 'deuda'} + $${creditAdded.toLocaleString('es-CO')} Saldo a Favor)`
      : 'Abono registrado';
    const base={sourceType:'payment',sourceId:pay.id,date:pay.date,type:received?'ingreso':'egreso',category:received?'Abono Cartera Mayorista (CxC)':'Pago a Proveedor / Taller (CxP)',entityType:received?'cliente':'proveedor',entityName:pay.entityName||'',reference:pay.reference||'',description:pay.notes||defaultDesc};
    const cash=Number(pay.amountPesos)||0;
    const scrap=Number(pay.scrapGoldGrams ?? pay.scrapGrams)||0;
    if(cash>0) ledger.push({...base,id:pay.id+'-money',method:resolvePaymentMoneyMethod(pay, db),amount:cash,scrapGrams:0});
    if(scrap>0) ledger.push({...base,id:pay.id+'-metal',method:'Retal de Oro 18K (Pago en Metal Físico)',amount:Number(pay.scrapGoldEquivalent)||Math.round(scrap*Number(pay.scrapGoldRate||0)),scrapGrams:scrap});
  });

  // Purchases of Puro 24K (Granalla/Lingotes)
  const puroPurchases = (db.puro24k && db.puro24k.purchases) || [];
  puroPurchases.forEach(pur => {
    ledger.push({
      id: pur.id,
      sourceType: 'puro_purchase',
      sourceId: pur.id,
      date: pur.date,
      type: 'egreso',
      category: 'Compra Oro Puro 24K (Granalla)',
      entityType: 'proveedor',
      entityName: pur.supplierName || 'Fundición Andina Metales Preciosos 24K',
      method: pur.paymentMethod || 'Transferencia Bancaria',
      reference: pur.invoiceRef || 'FAC-PURO',
      description: `Compra de ${pur.grams}g puro 24k @ $${Number(pur.costPerGram).toLocaleString('es-CO')}/g (${pur.notes || 'Granalla fina'})`,
      amount: Number(pur.totalCost) || (pur.grams * pur.costPerGram),
      scrapGrams: 0
    });
  });

  // Manual Cash Movements (Gastos, retiros, ingresos varios)
  (db.cashMovements || []).forEach(m => {
    ledger.push({
      id: m.id,
      sourceType: 'cash_movement',
      sourceId: m.id,
      date: m.date,
      type: m.type,
      category: m.category || (m.type === 'ingreso' ? 'Ingreso Vario' : 'Gasto Operativo'),
      entityType: 'general',
      entityName: m.concept || 'Movimiento de Caja',
      method: m.method || m.paymentMethod || 'Efectivo en Caja Bóveda Principal (COP)',
      reference: m.reference || 'MOV',
      description: m.notes || m.concept,
      amount: Number(m.amount) || 0,
      scrapGrams: 0
    });
  });

  // Sort chronological ascending to compute running balances
  ledger.sort((a, b) => new Date(a.date) - new Date(b.date));

  let runningBalance = 0;
  ledger.forEach(item => {
    if (item.type === 'ingreso') {
      runningBalance += item.amount;
    } else if (item.type === 'egreso') {
      runningBalance -= item.amount;
    }
    item.runningBalance = runningBalance;
  });

  return ledger;
}

const getLocalDateString = domain.dateKey;
function legacyDateString(dateInput) {
  if (!dateInput) {
    const now = new Date();
    return now.toLocaleDateString('en-CA');
  }
  if (typeof dateInput === 'string') {
    const trimmed = dateInput.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return trimmed;
    }
  }
  const d = new Date(dateInput);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-CA');
}

app.get('/api/cuadre-caja', (req, res) => {
  const db = readDB();
  const allLedger = compileCashLedger(db);
  const { period, startDate, endDate, method, type } = req.query;

  const now = new Date();
  const todayStr = getLocalDateString(now);
  const yesterdayDate = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const yesterdayStr = getLocalDateString(yesterdayDate);
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const monthPrefix = todayStr.slice(0, 7);

  let filtered = [...allLedger];

  filtered=domain.filterPeriod(filtered,period,startDate,endDate);

  if (method && method !== 'all') {
    filtered = filtered.filter(item => (item.method || '').toLowerCase().includes(method.toLowerCase()));
  }

  if (type && type !== 'all') {
    filtered = filtered.filter(item => item.type === type);
  }

  // Summary Metrics
  const totalInflows = filtered.filter(i => i.type === 'ingreso').reduce((a, b) => a + b.amount, 0);
  const totalOutflows = filtered.filter(i => i.type === 'egreso').reduce((a, b) => a + b.amount, 0);
  const netCashFlow = totalInflows - totalOutflows;
  const totalCreditsIssued = filtered.filter(i => i.type === 'credito_otorgado').reduce((a, b) => a + b.amount, 0);

  // Inflows breakdown
  const inflowCash = filtered.filter(i => i.type === 'ingreso' && classifyMethodKind(i.method, db) === 'caja').reduce((a, b) => a + b.amount, 0);
  const inflowScrap = filtered.filter(i => i.type === 'ingreso' && (i.method || '').toLowerCase().includes('retal')).reduce((a, b) => a + b.amount, 0);
  const inflowPuro = filtered.filter(i => i.type === 'ingreso' && (i.method || '').toLowerCase().includes('puro')).reduce((a, b) => a + b.amount, 0);
  const inflowTransfer = filtered.filter(i => i.type === 'ingreso' && classifyMethodKind(i.method, db) === 'banco').reduce((a, b) => a + b.amount, 0);
  const inflowScrapGrams = filtered.filter(i => i.type === 'ingreso' && i.scrapGrams > 0).reduce((a, b) => a + b.scrapGrams, 0);
  const inflowPuroGrams = filtered.filter(i => i.type === 'ingreso' && (Number(i.puroGrams) || 0) > 0).reduce((a, b) => a + (Number(b.puroGrams) || 0), 0);

  // Outflows breakdown
  const outflowPuroPurchases = filtered.filter(i => i.type === 'egreso' && i.category.includes('Puro')).reduce((a, b) => a + b.amount, 0);
  const outflowManoDeObra = filtered.filter(i => i.type === 'egreso' && (i.category.includes('Proveedor') || i.category.includes('Taller'))).reduce((a, b) => a + b.amount, 0);
  const outflowExpenses = filtered.filter(i => i.type === 'egreso' && i.category.includes('Gasto')).reduce((a, b) => a + b.amount, 0);

  // Supplier disbursements detail (Who was paid and how much)
  const supplierMap = {};
  filtered.filter(i => i.type === 'egreso' && (i.entityType === 'proveedor' || i.category.includes('Proveedor') || i.category.includes('Puro'))).forEach(item => {
    const sName = item.entityName || 'Proveedor';
    if (!supplierMap[sName]) {
      const dbSup = (db.suppliers || []).find(s => s.name === sName);
      supplierMap[sName] = {
        supplierName: sName,
        category: dbSup ? dbSup.category : 'Proveedor / Taller',
        totalPaid: 0,
        transactions: [],
        currentBalanceDuePesos: dbSup ? (dbSup.balanceDuePesos || 0) : 0,
        currentCreditBalancePesos: dbSup ? (Number(dbSup.creditBalancePesos) || 0) : 0,
        currentPuroInHandsGrams: dbSup ? (dbSup.puroInHandsGrams || 0) : 0
      };
    }
    supplierMap[sName].totalPaid += item.amount;
    supplierMap[sName].transactions.push(item);
  });
  const supplierDisbursements = Object.values(supplierMap).sort((a, b) => b.totalPaid - a.totalPaid);

  // Receivables status (Créditos totales vivos en el negocio)
  const clients = db.clients || [];
  const currentTotalDebtPesos = clients.reduce((a, c) => a + (Number(c.currentDebtPesos) || 0), 0);
  const currentTotalDebtGrams = clients.reduce((a, c) => a + (Number(c.currentDebtGrams) || 0), 0);
  const debtorsList = clients.filter(c => (Number(c.currentDebtPesos) || 0) > 0).map(c => ({
    id: c.id,
    name: c.tradeName || c.name,
    city: c.city,
    debtPesos: c.currentDebtPesos,
    debtGrams: c.currentDebtGrams,
    creditLimit: c.creditLimitPesos,
    riskLevel: c.riskLevel,
    lastPaymentDate: c.lastPaymentDate
  })).sort((a, b) => b.debtPesos - a.debtPesos);

  // Method balances across entire database
  const methodBalances = {};
  allLedger.forEach(item => {
    const m = item.method || 'Otros';
    if (!methodBalances[m]) {
      methodBalances[m] = { method: m, totalIn: 0, totalOut: 0, balance: 0 };
    }
    if (item.type === 'ingreso') {
      methodBalances[m].totalIn += item.amount;
      methodBalances[m].balance += item.amount;
    } else if (item.type === 'egreso') {
      methodBalances[m].totalOut += item.amount;
      methodBalances[m].balance -= item.amount;
    }
  });

  // Chronological items for display (latest first)
  const displayItems = [...filtered].reverse();

  res.json({
    success: true,
    summary: {
      totalInflows,
      totalOutflows,
      netCashFlow,
      totalCreditsIssued,
      inflowsBreakdown: {
        cash: inflowCash,
        transfer: inflowTransfer,
        scrapGold: inflowScrap,
        scrapGoldGrams: Number(inflowScrapGrams.toFixed(2)),
        puroGold: inflowPuro,
        puroGoldGrams: Number(inflowPuroGrams.toFixed(2))
      },
      outflowsBreakdown: {
        puro24k: outflowPuroPurchases,
        manoDeObra: outflowManoDeObra,
        expenses: outflowExpenses
      },
      receivables: {
        totalDebtPesos: currentTotalDebtPesos,
        totalDebtGrams: Number(currentTotalDebtGrams.toFixed(2)),
        clientsWithDebtCount: debtorsList.length,
        debtorsList
      },
      supplierDisbursements,
      methodBalances: Object.values(methodBalances)
    },
    items: displayItems
  });
});

app.post('/api/cash-movements', asyncRoute(async (req,res) => {
  const db = await getDB();
  if (!db.cashMovements) db.cashMovements = [];

  const { type, category, concept, amount, method, reference, notes, date } = req.body;
  if (!concept || !amount || Number(amount) <= 0) {
    return res.status(400).json({ success: false, message: 'Concepto y monto válido son requeridos.' });
  }

  const chosenMethod = method || req.body.paymentMethod || 'Efectivo en Caja Bóveda Principal (COP)';
  const mov = {
    id: 'mov-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
    date: date ? (/^\d{4}-\d{2}-\d{2}$/.test(date) ? date+'T00:00:00-05:00' : date) : new Date().toISOString(),
    type: type || 'egreso',
    category: category || (type === 'ingreso' ? 'Ingreso Extraordinario' : 'Gasto Operativo'),
    concept: concept.trim(),
    amount: Number(amount) || 0,
    method: chosenMethod,
    paymentMethod: chosenMethod,
    reference: reference || 'MOV-' + Date.now().toString().slice(-6),
    notes: notes || ''
  };

  db.cashMovements.unshift(mov);
  await writeDB(db);

  res.status(201).json({ success: true, movement: mov, message: 'Movimiento de caja registrado exitosamente.' });
}));

const isInternalTransferMov = m => Boolean(
  m && (m.isInternalTransfer || m.transferGroupId || String(m.category || '').trim().toLowerCase() === 'transferencia interna')
);

app.post('/api/cash-movements/transfer', asyncRoute(async (req, res) => {
  const db = await getDB();
  if (!db.cashMovements) db.cashMovements = [];

  const fromMethod = domain.text(req.body.fromMethod, 'Cuenta o caja origen', { required: true });
  const toMethod = domain.text(req.body.toMethod, 'Cuenta o caja destino', { required: true });
  if (normalizeMethodKey(fromMethod) === normalizeMethodKey(toMethod)) {
    domain.fail('La cuenta de origen y la cuenta de destino deben ser diferentes.');
  }
  const fromKind = classifyMethodKind(fromMethod, db);
  const toKind = classifyMethodKind(toMethod, db);
  if (!['caja', 'banco'].includes(fromKind) || !['caja', 'banco'].includes(toKind)) {
    domain.fail('Solo se pueden mover fondos entre cuentas bancarias y cajas/bóveda de efectivo.');
  }

  const amount = domain.money(domain.number(req.body.amount, 'Monto a transferir', { positive: true }));
  if (amount <= 0) {
    domain.fail('El monto a transferir debe ser mayor a cero.');
  }

  const dateVal = req.body.date
    ? (/^\d{4}-\d{2}-\d{2}$/.test(req.body.date) ? req.body.date + 'T12:00:00-05:00' : req.body.date)
    : new Date().toISOString();
  const transferGroupId = 'trf-' + crypto.randomUUID();
  const ref = domain.text(req.body.reference, 'Referencia', { fallback: 'TRF-' + Date.now().toString().slice(-6) });
  const notes = domain.text(req.body.notes, 'Notas', { fallback: '' });
  const customConcept = domain.text(req.body.concept, 'Concepto', { fallback: '' });
  const baseStamp = Date.now() + '-' + Math.random().toString(36).substring(2, 6);

  const outflow = {
    id: `mov-trf-out-${baseStamp}`,
    date: dateVal,
    type: 'egreso',
    category: 'Transferencia Interna',
    concept: customConcept ? `${customConcept} (Salida hacia ${toMethod})` : `Traslado hacia ${toMethod}`,
    amount,
    method: fromMethod,
    paymentMethod: fromMethod,
    reference: ref,
    thirdParty: toMethod,
    transferGroupId,
    isInternalTransfer: true,
    notes: notes || `Movimiento interno de fondos: ${fromMethod} → ${toMethod}`
  };

  const inflow = {
    id: `mov-trf-in-${baseStamp}`,
    date: dateVal,
    type: 'ingreso',
    category: 'Transferencia Interna',
    concept: customConcept ? `${customConcept} (Entrada desde ${fromMethod})` : `Traslado desde ${fromMethod}`,
    amount,
    method: toMethod,
    paymentMethod: toMethod,
    reference: ref,
    thirdParty: fromMethod,
    transferGroupId,
    isInternalTransfer: true,
    notes: notes || `Movimiento interno de fondos: ${fromMethod} → ${toMethod}`
  };

  db.cashMovements.unshift(inflow, outflow);
  await writeDB(db);

  res.status(201).json({
    success: true,
    transferGroupId,
    outflow,
    inflow,
    message: `Traslado de $${amount.toLocaleString('es-CO')} registrado: ${fromMethod} → ${toMethod}.`
  });
}));

app.delete('/api/cash-movements/:id', asyncRoute(async (req,res) => {
  const db = await getDB();
  if (!db.cashMovements) db.cashMovements = [];

  const mov = db.cashMovements.find(m => m.id === req.params.id);
  if (!mov) {
    return res.status(404).json({ success: false, message: 'Movimiento no encontrado.' });
  }

  if (mov.transferGroupId) {
    db.cashMovements = db.cashMovements.filter(m => m.transferGroupId !== mov.transferGroupId);
  } else {
    db.cashMovements = db.cashMovements.filter(m => m.id !== req.params.id);
  }
  await writeDB(db);

  res.json({
    success: true,
    message: mov.transferGroupId ? 'Transferencia interna reversada en ambas cuentas.' : 'Movimiento de caja eliminado.'
  });
}));

// === MÓDULO DE GASTOS OPERATIVOS (OPEX) ===
app.get('/api/gastos-operativos', (req, res) => {
  const db = readDB();
  const allMovements = db.cashMovements || [];
  const rates = db.rates || {};
  const averages = calculateAverages(db);
  const puroBenchmark = Number(averages.promedioPuro24k ?? rates.oro24k_fino_benchmark ?? 0);

  // Filter only operating expenses (type: egreso, excluding internal transfers between accounts)
  let expenses = allMovements.filter(m => m.type === 'egreso' && !isInternalTransferMov(m));

  const { period, startDate, endDate, category, method, search } = req.query;
  const now = new Date();
  const todayStr = getLocalDateString(now);
  const yesterdayDate = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const yesterdayStr = getLocalDateString(yesterdayDate);
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const monthPrefix = todayStr.slice(0, 7);
  
  // Previous month calculation
  const prevMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const prevMonthPrefix = getLocalDateString(prevMonthDate).slice(0, 7);
  const yearPrefix = todayStr.slice(0, 4);

  expenses=domain.filterPeriod(expenses,period,startDate,endDate);

  if (category && category !== 'all') {
    expenses = expenses.filter(item => (item.category || '').toLowerCase() === category.toLowerCase());
  }

  if (method && method !== 'all') {
    expenses = expenses.filter(item => (item.method || item.paymentMethod || '').toLowerCase().includes(method.toLowerCase()));
  }

  if (search) {
    const normalize = str => (str || '').normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const q = normalize(search.trim());
    expenses = expenses.filter(item =>
      normalize(item.concept).includes(q) ||
      normalize(item.reference).includes(q) ||
      normalize(item.beneficiary || item.thirdParty).includes(q) ||
      normalize(item.category).includes(q) ||
      normalize(item.notes).includes(q)
    );
  }

  // Sort chronological descending (most recent first)
  expenses.sort((a, b) => new Date(b.date) - new Date(a.date));

  // Compute Metrics
  const totalExpenses = expenses.reduce((acc, m) => acc + (Number(m.amount) || 0), 0);
  const totalGrams24kEquivalent = puroBenchmark > 0 ? Number((totalExpenses / puroBenchmark).toFixed(2)) : 0;

  // Category Breakdown
  const catMap = {};
  const defaultColors = {
    'Nómina & Comisiones Mayoristas': { color: '#38bdf8', icon: '👥' },
    'Seguridad, Blindaje & Transporte': { color: '#ef4444', icon: '🛡️' },
    'Arrendamiento & Mantenimiento Bóveda': { color: '#f59e0b', icon: '🏢' },
    'Pólizas de Seguro de Metales': { color: '#8b5cf6', icon: '📜' },
    'Suministros de Bóveda & Empaque': { color: '#10b981', icon: '📦' },
    'Servicios Públicos & Conectividad': { color: '#06b6d4', icon: '⚡' },
    'Gastos Bancarios & 4x1000': { color: '#f97316', icon: '🏦' },
    'Honorarios Legales & Auditoría': { color: '#a855f7', icon: '⚖️' },
    'Viáticos & Giras Comerciales': { color: '#ec4899', icon: '✈️' },
    'Gastos Varios & Caja Menor': { color: '#64748b', icon: '☕' }
  };

  expenses.forEach(m => {
    const c = m.category || 'Otros Gastos';
    if (!catMap[c]) {
      const meta = defaultColors[c] || { color: '#d4af37', icon: '🧾' };
      catMap[c] = { category: c, amount: 0, count: 0, color: meta.color, icon: meta.icon };
    }
    catMap[c].amount += Number(m.amount) || 0;
    catMap[c].count++;
  });

  const categoryBreakdown = Object.values(catMap).map(c => ({
    ...c,
    percentage: totalExpenses > 0 ? Number(((c.amount / totalExpenses) * 100).toFixed(1)) : 0
  })).sort((a, b) => b.amount - a.amount);

  // Method Breakdown
  const methodMap = {};
  expenses.forEach(m => {
    const met = m.method || m.paymentMethod || 'Efectivo en Caja Bóveda Principal (COP)';
    if (!methodMap[met]) methodMap[met] = { method: met, amount: 0, count: 0 };
    methodMap[met].amount += Number(m.amount) || 0;
    methodMap[met].count++;
  });

  const methodBreakdown = Object.values(methodMap).map(m => ({
    ...m,
    percentage: totalExpenses > 0 ? Number(((m.amount / totalExpenses) * 100).toFixed(1)) : 0
  })).sort((a, b) => b.amount - a.amount);

  // Top category
  const topCategory = categoryBreakdown[0] || { category: 'Sin gastos', amount: 0, percentage: 0, color: '#64748b', icon: '🧾' };

  const bounds=domain.periodBounds(period,startDate,endDate);
  const daysCount=bounds?Math.round((new Date(bounds[1]+'T12:00:00Z')-new Date(bounds[0]+'T12:00:00Z'))/86400000)+1:Math.max(1,expenses.length?Math.round((Date.now()-new Date(expenses.at(-1).date))/86400000)+1:1);
  const averageDaily = Math.round(totalExpenses / daysCount);

  // OPEX / Sales ratio
  const orders = db.orders || [];
  const totalSales = domain.filterPeriod(orders,period,startDate,endDate).reduce((acc, o) => acc + (Number(o.totalAmount) || 0), 0);
  const opexToSalesRatio = totalSales > 0 ? Number(((totalExpenses / totalSales) * 100).toFixed(1)) : 0;

  res.json({
    success: true,
    summary: {
      totalExpenses,
      totalGrams24kEquivalent,
      averageDaily,
      topCategory,
      totalTransactions: expenses.length,
      categoryBreakdown,
      methodBreakdown,
      opexToSalesRatio,
      totalSalesRef: totalSales
    },
    expenses
  });
});

app.post('/api/gastos-operativos', asyncRoute(async (req,res) => {
  const db = await getDB();
  if (!db.cashMovements) db.cashMovements = [];

  const { date, category, concept, amount, method, reference, beneficiary, notes } = req.body;
  domain.text(concept,'Concepto',{required:true});
  if (!concept || !amount || Number(amount) <= 0) {
    return res.status(400).json({ success: false, message: 'Concepto y monto válido mayor a cero son obligatorios.' });
  }

  const chosenMethod = method || req.body.paymentMethod || 'Efectivo en Caja Bóveda Principal (COP)';
  const newExpense = {
    id: 'exp-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
    date: date ? (/^\d{4}-\d{2}-\d{2}$/.test(date) ? date+'T00:00:00-05:00' : date) : new Date().toISOString(),
    type: 'egreso',
    category: category || 'Gastos Varios & Caja Menor',
    concept: concept.trim(),
    amount: Number(amount),
    method: chosenMethod,
    paymentMethod: chosenMethod,
    reference: reference ? reference.trim() : 'EG-' + Date.now().toString().slice(-6),
    beneficiary: beneficiary ? beneficiary.trim() : '',
    thirdParty: beneficiary ? beneficiary.trim() : '',
    notes: notes ? notes.trim() : ''
  };

  db.cashMovements.unshift(newExpense);
  await writeDB(db);

  res.status(201).json({ success: true, expense: newExpense, message: 'Gasto operativo registrado exitosamente.' });
}));

app.put('/api/gastos-operativos/:id', asyncRoute(async (req,res) => {
  req.body=Object.fromEntries(Object.entries(req.body).filter(([key])=>["date","category","concept","amount","method","reference","beneficiary","notes"].includes(key)));
  const db = await getDB();
  if (!db.cashMovements) db.cashMovements = [];

  const idx = db.cashMovements.findIndex(m => m.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ success: false, message: 'Gasto no encontrado.' });
  }

  if (req.body.amount !== undefined) {
    const parsedAmt = Number(req.body.amount);
    if (isNaN(parsedAmt) || parsedAmt <= 0) {
      return res.status(400).json({ success: false, message: 'El monto del gasto debe ser un número mayor a cero.' });
    }
  }

  const existing = db.cashMovements[idx];
  if(existing.type!=='egreso' || isInternalTransferMov(existing)) domain.fail('Este movimiento no es un gasto operativo.');
  const updatedMethod = req.body.method || existing.method || existing.paymentMethod || 'Efectivo en Caja Bóveda Principal (COP)';
  db.cashMovements[idx] = {
    ...existing,
    ...req.body,
    id: existing.id,
    type: 'egreso',
    amount: (req.body.amount !== undefined && !isNaN(Number(req.body.amount))) ? Number(req.body.amount) : existing.amount,
    concept: req.body.concept ? req.body.concept.trim() : existing.concept,
    category: req.body.category || existing.category,
    method: updatedMethod,
    paymentMethod: updatedMethod,
    reference: req.body.reference !== undefined ? req.body.reference.trim() : existing.reference,
    beneficiary: req.body.beneficiary !== undefined ? req.body.beneficiary.trim() : (existing.beneficiary || existing.thirdParty || ''),
    thirdParty: req.body.beneficiary !== undefined ? req.body.beneficiary.trim() : (existing.thirdParty || ''),
    notes: req.body.notes !== undefined ? req.body.notes.trim() : existing.notes
  };

  await writeDB(db);
  res.json({ success: true, expense: db.cashMovements[idx], message: 'Gasto operativo actualizado exitosamente.' });
}));

app.delete('/api/gastos-operativos/:id', asyncRoute(async (req,res) => {
  const db = await getDB();
  if (!db.cashMovements) db.cashMovements = [];

  const exp = db.cashMovements.find(m => m.id === req.params.id);
  if (!exp) {
    return res.status(404).json({ success: false, message: 'Gasto no encontrado.' });
  }

  if(exp.type!=='egreso' || isInternalTransferMov(exp)) domain.fail('Este movimiento no es un gasto operativo.');
  db.cashMovements = db.cashMovements.filter(m => m.id !== req.params.id);
  await writeDB(db);

  res.json({ success: true, message: 'Gasto operativo eliminado correctamente.' });
}));

// === Balance General Financiero & Estado Patrimonial ===
app.get('/api/balance-general', (req, res) => {
  const db = readDB();
  const averages = calculateAverages(db);
  const rates = db.rates || {};
  const puroBenchmark = Number(averages.promedioPuro24k ?? rates.oro24k_fino_benchmark ?? 0);
  const retalRate = Number(rates.retal_oro18k_compra ?? 0);
  const plataRate = Number(rates.plata925_venta ?? 0);

  // 1. Activos Disponibles (Caja & Bancos)
  const allLedger = compileCashLedger(db);
  const methodMap = {};
  allLedger.forEach(item => {
    const m = item.method || 'Otros';
    if (!methodMap[m]) methodMap[m] = { name: m, totalIn: 0, totalOut: 0, balance: 0 };
    if (item.type === 'ingreso') {
      methodMap[m].totalIn += item.amount;
      methodMap[m].balance += item.amount;
    } else if (item.type === 'egreso') {
      methodMap[m].totalOut += item.amount;
      methodMap[m].balance -= item.amount;
    }
  });

  // Filter out physical scrap/puro metal and credit accounts from liquid cash accounts to avoid double-counting with physical realizable inventory
  const liquidAccounts = Object.values(methodMap)
    .filter(acc => {
      const kind = classifyMethodKind(acc.name, db);
      return kind === 'caja' || kind === 'banco';
    })
    .map(acc => ({
      name: acc.name,
      balance: acc.balance,
      type: classifyMethodKind(acc.name, db) === 'caja' ? 'caja' : 'banco'
    }));

  const totalCashAndBanks = liquidAccounts.reduce((acc, a) => acc + a.balance, 0);

  // 2. Activos Exigibles (Cuentas por Cobrar - CxC Cartera)
  const clients = db.clients || [];
  const totalReceivablesPesos = clients.reduce((acc, c) => acc + (Number(c.currentDebtPesos) || 0), 0);
  const totalReceivablesGrams = Number(clients.reduce((acc, c) => acc + (Number(c.currentDebtGrams) || 0), 0).toFixed(2));
  const activeDebtors = clients.filter(c => (Number(c.currentDebtPesos) || 0) > 0).map(c => ({
    id: c.id,
    name: c.tradeName || c.name,
    city: c.city,
    debtPesos: Number(c.currentDebtPesos) || 0,
    debtGrams: Number(c.currentDebtGrams) || 0,
    creditLimit: Number(c.creditLimitPesos) || 50000000,
    riskLevel: c.riskLevel
  })).sort((a, b) => b.debtPesos - a.debtPesos);

  // 3. Activos Realizables (Inventario Físico en Bóveda y Talleres)
  const items = db.items || [];
  const italianItems = items.filter(i => i.category === 'italiano');
  const nationalItems = items.filter(i => i.category === 'nacional');
  const otherItems = items.filter(i => i.category !== 'italiano' && i.category !== 'nacional');

  const italianGrams = Number(italianItems.reduce((acc, i) => acc + (Number(i.weightGrams) || 0), 0).toFixed(2));
  const italianValuation = italianItems.reduce((acc, i) => acc + (Number(i.weightGrams) * Number(i.costPerGram)), 0);

  const nationalGrams = Number(nationalItems.reduce((acc, i) => acc + (Number(i.weightGrams) || 0), 0).toFixed(2));
  const nationalValuation = nationalItems.reduce((acc, i) => acc + (Number(i.weightGrams) * Number(i.costPerGram)), 0);

  const otherGrams = Number(otherItems.reduce((acc, i) => acc + (Number(i.weightGrams) || 0), 0).toFixed(2));
  const otherValuation = otherItems.reduce((acc, i) => acc + (Number(i.weightGrams) * Number(i.costPerGram)), 0);

  // Oro Puro 24K en Bóveda
  const puroGramsVault = Number((db.puro24k && db.puro24k.stockGrams) || 0);
  const puroCostAvg = Number(averages.promedioPuro24k ?? puroBenchmark ?? 0);
  const puroValuationVault = Math.round(puroGramsVault * puroCostAvg);

  // Oro Puro 24K en Talleres de Maquila (Activo Propio en Custodia / Transformación)
  const suppliers = db.suppliers || [];
  const puroGramsInWorkshops = Number(suppliers.reduce((acc, s) => acc + (Number(s.puroInHandsGrams) || 0), 0).toFixed(2));
  const puroValuationWorkshops = Math.round(puroGramsInWorkshops * puroCostAvg);

  // Saldos a Favor / Anticipos con Proveedores y Talleres (Activo Exigible)
  const totalSupplierAdvancesPesos = suppliers.reduce((acc, s) => acc + (Number(s.creditBalancePesos) || 0), 0);
  const suppliersWithCredit = suppliers
    .filter(s => (Number(s.creditBalancePesos) || 0) > 0)
    .map(s => ({
      id: s.id,
      name: s.name,
      category: s.category,
      creditBalancePesos: Number(s.creditBalancePesos) || 0
    }))
    .sort((a, b) => b.creditBalancePesos - a.creditBalancePesos);

  // Retal de Oro 18K en Bóveda
  const payments = db.payments || [];
  const retalPaymentsGrams = domain.retalStock(db);
  const retalValuation = Math.round(retalPaymentsGrams * retalRate);

  const inventorySummary = {
    joyeriaItaliana18k: { grams: italianGrams, costRateAvg: averages.promedioItaliano, totalValue: italianValuation },
    joyeriaNacional18k: { grams: nationalGrams, costRateAvg: averages.promedioNacional, totalValue: nationalValuation },
    joyeriaOtrasCategorias18k: { grams: otherGrams, totalValue: otherValuation },
    oroPuro24kBoveda: { grams: puroGramsVault, costRateAvg: puroCostAvg, totalValue: puroValuationVault },
    oroPuro24kEnTalleres: { grams: puroGramsInWorkshops, costRateAvg: puroCostAvg, totalValue: puroValuationWorkshops },
    retalOro18kBoveda: { grams: Number(retalPaymentsGrams.toFixed(2)), rate: retalRate, totalValue: retalValuation },
    totalInventoryGrams: Number((italianGrams + nationalGrams + otherGrams + puroGramsVault + puroGramsInWorkshops + retalPaymentsGrams).toFixed(2)),
    totalInventoryValue: italianValuation + nationalValuation + otherValuation + puroValuationVault + puroValuationWorkshops + retalValuation
  };

  // TOTAL ACTIVOS (Disponibles + Cartera CxC + Anticipos/Saldos a Favor Proveedores + Inventario)
  const totalExigiblePesos = totalReceivablesPesos + totalSupplierAdvancesPesos;
  const totalAssets = totalCashAndBanks + totalExigiblePesos + inventorySummary.totalInventoryValue;
  const totalAssetsPuroGramsEq = puroBenchmark > 0 ? Number((totalAssets / puroBenchmark).toFixed(2)) : 0;

  // 4. PASIVOS (Cuentas por Pagar Proveedores, Manos de Obra Talleres & Anticipos / Saldos a Favor Clientes)
  const totalPayablesPesos = suppliers.reduce((acc, s) => acc + Math.max(0,domain.supplierDebt(s)-(Number(s.balanceManoDeObra)||0)), 0);
  const totalManoDeObraDue = suppliers.reduce((acc, s) => acc + (Number(s.balanceManoDeObra) || 0), 0);
  const totalClientAdvancesPesos = clients.reduce((acc, c) => acc + (Number(c.creditBalancePesos) || 0), 0);
  const clientsWithCredit = clients
    .filter(c => (Number(c.creditBalancePesos) || 0) > 0)
    .map(c => ({
      id: c.id,
      name: c.tradeName || c.name,
      city: c.city,
      creditBalancePesos: Number(c.creditBalancePesos) || 0
    }))
    .sort((a, b) => b.creditBalancePesos - a.creditBalancePesos);
  const totalLiabilities = suppliers.reduce((sum,supplier)=>sum+domain.supplierDebt(supplier),0) + totalClientAdvancesPesos;

  const creditorsList = suppliers.filter(s => (Number(s.balanceDuePesos) || 0) > 0 || (Number(s.balanceManoDeObra) || 0) > 0).map(s => ({
    id: s.id,
    name: s.name,
    category: s.category,
    balanceDuePesos: Math.max(0,domain.supplierDebt(s)-(Number(s.balanceManoDeObra)||0)),
    balanceManoDeObra: Number(s.balanceManoDeObra) || 0,
    puroInHandsGrams: Number(s.puroInHandsGrams) || 0,
    totalOwed: domain.supplierDebt(s)
  })).sort((a, b) => b.totalOwed - a.totalOwed);

  // 5. PATRIMONIO NETO / CAPITAL CONTABLE (Activo - Pasivo)
  const netWorth = totalAssets - totalLiabilities;
  const netWorthPuroGramsEq = puroBenchmark > 0 ? Number((netWorth / puroBenchmark).toFixed(2)) : 0;
  const workingCapital = (totalCashAndBanks + totalExigiblePesos + inventorySummary.totalInventoryValue) - totalLiabilities;

  // Utilidad Neta Acumulada & Estado de Resultados
  const orders = db.orders || [];
  const orderCost = o => {
    if (o.totalCostAmount !== undefined && o.totalCostAmount !== null && o.totalCostAmount !== '' && Number.isFinite(Number(o.totalCostAmount))) {
      return Number(o.totalCostAmount);
    }
    return (o.items || []).reduce((sum, it) => sum + Math.round((Number(it.weightGrams) || 0) * (Number(it.costPerGram) || 0)), 0);
  };
  const orderGrossMargin = o => {
    if (o.grossMargin !== undefined && o.grossMargin !== null && o.grossMargin !== '' && Number.isFinite(Number(o.grossMargin))) {
      return Number(o.grossMargin);
    }
    if (o.profitMargin !== undefined && o.profitMargin !== null && o.profitMargin !== '' && Number.isFinite(Number(o.profitMargin))) {
      return Number(o.profitMargin);
    }
    return (Number(o.totalAmount) || 0) - orderCost(o);
  };
  const totalSalesVolume = orders.reduce((acc, o) => acc + (Number(o.totalAmount) || 0), 0);
  const totalCostOfGoodsSold = orders.reduce((acc, o) => acc + orderCost(o), 0);
  const totalGramsSold = Number(orders.reduce((acc, o) => acc + (Number(o.totalGrams) || 0), 0).toFixed(2));
  const grossProfit = orders.reduce((acc, o) => acc + orderGrossMargin(o), 0);

  const parseMoFromDesc = desc => {
    const m = String(desc || '').match(/Mano de obra:\s*\$?([\d.,]+)\s*\/g/i);
    if (!m) return 0;
    const normalized = m[1].replace(/[.,](?=\d{3}(?:\D|$))/g, '').replace(',', '.');
    return Math.max(0, Number(normalized) || 0);
  };
  const deliveriesList = (db.puro24k && db.puro24k.deliveries) || [];
  const resolveLineMoRate = line => {
    if (line.manoDeObraPerGram !== undefined && line.manoDeObraPerGram !== null && line.manoDeObraPerGram !== '' && Number.isFinite(Number(line.manoDeObraPerGram))) {
      return Math.max(0, Number(line.manoDeObraPerGram));
    }
    const item = (db.items || []).find(i => i.id === line.itemId);
    if (item && item.manoDeObraPerGram !== undefined && item.manoDeObraPerGram !== null && Number.isFinite(Number(item.manoDeObraPerGram))) {
      return Math.max(0, Number(item.manoDeObraPerGram));
    }
    const linkedDelivery = deliveriesList.find(d => d.type === 'recepcion_prenda' && d.itemCreatedId && d.itemCreatedId === (item?.id || line.itemId));
    if (linkedDelivery && Number(linkedDelivery.manoDeObraRate) > 0) {
      return Number(linkedDelivery.manoDeObraRate);
    }
    return item ? parseMoFromDesc(item.description) : 0;
  };
  const totalManoDeObraSold = orders.reduce((acc, o) => {
    const c = orderCost(o);
    const rawMo = (o.items || []).reduce((sum, line) => sum + Math.round((Number(line.weightGrams) || 0) * resolveLineMoRate(line)), 0);
    return acc + Math.min(c, Math.max(0, rawMo));
  }, 0);
  const totalMetalCostOfGoodsSold = Math.max(0, totalCostOfGoodsSold - totalManoDeObraSold);
  const avgManoDeObraPerGramSold = totalGramsSold > 0 ? Math.round(totalManoDeObraSold / totalGramsSold) : 0;

  const normCat = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const isCapitalInjection = m => m.type === 'ingreso' && (normCat(m.category).includes('capital') || normCat(m.category).includes('aporte'));
  const isProfitWithdrawal = m => m.type === 'egreso' && normCat(m.category).includes('retiro') && normCat(m.category).includes('utilidad');
  const cashMovs = db.cashMovements || [];
  const operatingExpenses = cashMovs.filter(m => m.type === 'egreso' && !isProfitWithdrawal(m) && !isInternalTransferMov(m)).reduce((acc, m) => acc + (Number(m.amount) || 0), 0);
  const profitWithdrawals = cashMovs.filter(m => isProfitWithdrawal(m)).reduce((acc, m) => acc + (Number(m.amount) || 0), 0);
  const otherOperatingIncome = cashMovs.filter(m => m.type === 'ingreso' && !isCapitalInjection(m) && !isInternalTransferMov(m)).reduce((acc, m) => acc + (Number(m.amount) || 0), 0);

  const netProfit = grossProfit + otherOperatingIncome - operatingExpenses;
  const retainedEarnings = netProfit - profitWithdrawals;
  const grossMarginPct = totalSalesVolume > 0 ? Number(((grossProfit / totalSalesVolume) * 100).toFixed(2)) : 0;
  const netMarginPct = totalSalesVolume > 0 ? Number(((netProfit / totalSalesVolume) * 100).toFixed(2)) : 0;
  const avgProfitPerGram = totalGramsSold > 0 ? Math.round(grossProfit / totalGramsSold) : 0;
  const netProfitGramsEq24k = puroBenchmark > 0 ? Number((netProfit / puroBenchmark).toFixed(2)) : 0;

  const accumulatedProfitMargin = grossProfit;

  // Capital Social Inicial Aportado / Reservas
  const initialCapitalContribution = Math.max(0, netWorth - retainedEarnings);

  // 6. Ratios Financieros
  const solvencyRatio = totalLiabilities > 0 ? Number((totalAssets / totalLiabilities).toFixed(2)) : 999;
  const acidTestRatio = totalLiabilities > 0 ? Number(((totalCashAndBanks + totalExigiblePesos) / totalLiabilities).toFixed(2)) : 999;
  const debtToAssetRatio = totalAssets > 0 ? Number(((totalLiabilities / totalAssets) * 100).toFixed(1)) : 0;
  const metalAllocationPct = totalAssets > 0 ? Number(((inventorySummary.totalInventoryValue / totalAssets) * 100).toFixed(1)) : 0;
  const receivablesAllocationPct = totalAssets > 0 ? Number(((totalExigiblePesos / totalAssets) * 100).toFixed(1)) : 0;
  const cashAllocationPct = totalAssets > 0 ? Number(((totalCashAndBanks / totalAssets) * 100).toFixed(1)) : 0;

  res.json({
    success: true,
    asOfDate: new Date().toISOString(),
    rates: {
      oro24k_fino_benchmark: puroBenchmark,
      retal_oro18k_compra: retalRate,
      plata925_venta: plataRate,
      promedios: averages
    },
    activos: {
      total: totalAssets,
      totalGramsEq24k: totalAssetsPuroGramsEq,
      disponible: {
        total: totalCashAndBanks,
        cuentas: liquidAccounts
      },
      exigible: {
        totalPesos: totalExigiblePesos,
        carteraClientesPesos: totalReceivablesPesos,
        anticiposProveedoresPesos: totalSupplierAdvancesPesos,
        suppliersWithCreditCount: suppliersWithCredit.length,
        suppliersWithCredit,
        totalGrams18k: totalReceivablesGrams,
        activeDebtorsCount: activeDebtors.length,
        debtors: activeDebtors
      },
      realizable: inventorySummary
    },
    pasivos: {
      total: totalLiabilities,
      proveedoresPesos: totalPayablesPesos,
      manosDeObraTalleres: totalManoDeObraDue,
      anticiposClientesPesos: totalClientAdvancesPesos,
      clientsWithCreditCount: clientsWithCredit.length,
      clientsWithCredit,
      creditors: creditorsList
    },
    patrimonio: {
      netWorth,
      netWorthGramsEq24k: netWorthPuroGramsEq,
      workingCapital,
      accumulatedProfitMargin,
      netProfit,
      operatingExpenses,
      retainedEarnings,
      totalSalesVolume,
      initialCapitalContribution
    },
    resultados: {
      ordersCount: orders.length,
      totalSalesVolume,
      totalCostOfGoodsSold,
      totalMetalCostOfGoodsSold,
      totalManoDeObraSold,
      avgManoDeObraPerGramSold,
      totalGramsSold,
      grossProfit,
      grossMarginPct,
      avgProfitPerGram,
      otherOperatingIncome,
      operatingExpenses,
      netProfit,
      netMarginPct,
      netProfitGramsEq24k,
      profitWithdrawals,
      retainedEarnings
    },
    ratios: {
      solvencyRatio,
      acidTestRatio,
      debtToAssetRatio,
      metalAllocationPct,
      receivablesAllocationPct,
      cashAllocationPct
    }
  });
});

// =========================================================
// MÓDULO DE AUTENTICACIÓN, USUARIOS & CONTROL DE ACCESO (RBAC)
// =========================================================

// 1. Login Endpoint
app.post('/api/auth/login', asyncRoute(async (req,res) => {
  const db = await getDB();
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ success: false, message: 'Ingresa tu usuario y contraseña.' });
  }

  const cleanUser = username.trim().toLowerCase();
  const user = db.users.find(u =>
    (u.username && u.username.toLowerCase() === cleanUser) ||
    (u.email && u.email.toLowerCase() === cleanUser) ||
    (cleanUser === 'admin' && (u.username === 'superadmin' || u.role === 'superadmin'))
  );

  if (!user) {
    return res.status(401).json({ success: false, message: 'Usuario o correo no encontrado.' });
  }

  if (user.status !== 'activo') {
    return res.status(403).json({ success: false, message: 'Tu cuenta se encuentra inactiva. Contacta al Super Administrador.' });
  }

  // Password verification: checks regular hash OR master fallback for superadmin
  const isValid = verifyPassword(password, user.passwordHash, user.salt);

  if (!isValid) {
    return res.status(401).json({ success: false, message: 'Contraseña incorrecta. Verifica tus credenciales.' });
  }

  const roleData = (db.roles && db.roles[user.role]) || DEFAULT_ROLES[user.role] || DEFAULT_ROLES.comercial;
  const token = createAuthToken(user, roleData);
  db.sessions=db.sessions.filter(session=>session.expiresAt>Date.now());
  db.sessions.push({id:tokenHash(token),userId:user.id,expiresAt:Date.now()+30*24*60*60*1000});
  if(!user.passwordHash.startsWith('pbkdf2$')) {const upgraded=hashPassword(password);user.passwordHash=upgraded.hash;user.salt=upgraded.salt;}

  user.lastLogin = new Date().toISOString();
  await writeDB(db);

  const sessionData = {
    token,
    userId: user.id,
    username: user.username,
    name: user.name,
    email: user.email,
    role: user.role,
    roleData,
    permissions: roleData.permissions || {},
    createdAt: Date.now(),
    expiresAt: Date.now() + (30 * 24 * 60 * 60 * 1000)
  };
  activeSessions.set(token, sessionData);

  res.json({
    success: true,
    message: `¡Bienvenido de nuevo, ${user.name}!`,
    token,
    user: {
      id: user.id,
      name: user.name,
      username: user.username,
      email: user.email,
      role: user.role,
      roleName: roleData.name,
      roleBadge: roleData.badge,
      roleColor: roleData.color,
      status: user.status,
      phone: user.phone,
      lastLogin: user.lastLogin
    },
    permissions: roleData.permissions || {},
    roles: db.roles || DEFAULT_ROLES
  });
}));

// 2. Validate current session / user profile
app.get('/api/auth/me', asyncRoute(async (req,res) => {
  const db = await getDB();
  const authHeader = req.headers.authorization || req.headers['x-auth-token'] || req.query.token;
  const token = authHeader ? authHeader.replace(/^Bearer\s+/i, '').trim() : null;

  const payload = verifyAuthToken(token);
  if (!payload) {
    return res.status(401).json({ success: false, message: 'Sesión no iniciada o token expirado.' });
  }

  const user = db.users.find(u => u.id === payload.userId || (payload.username && u.username === payload.username));
  if (!user || user.status !== 'activo') {
    if (token) activeSessions.delete(token);
    return res.status(403).json({ success: false, message: 'Usuario no disponible o inactivo.' });
  }

  const roleData = (db.roles && db.roles[user.role]) || DEFAULT_ROLES[user.role] || DEFAULT_ROLES.comercial;

  res.json({
    success: true,
    user: {
      id: user.id,
      name: user.name,
      username: user.username,
      email: user.email,
      role: user.role,
      roleName: roleData.name,
      roleBadge: roleData.badge,
      roleColor: roleData.color,
      status: user.status,
      phone: user.phone,
      lastLogin: user.lastLogin
    },
    permissions: roleData.permissions || {},
    roles: db.roles || DEFAULT_ROLES
  });
}));

// 3. Logout
app.post('/api/auth/logout', asyncRoute(async (req,res) => {
  const db=await getDB();
  db.sessions=db.sessions.filter(session=>session.id!==tokenHash(req.authToken));
  activeSessions.delete(req.authToken);
  await writeDB(db);
  res.json({success:true,message:'Sesión cerrada correctamente.'});
}));

// 4. Users CRUD
app.get('/api/users', (req, res) => {
  const db = readDB();
  const users = (db.users || []).map(u => ({
    id: u.id,
    name: u.name,
    username: u.username,
    email: u.email || '',
    role: u.role,
    status: u.status || 'activo',
    phone: u.phone || '',
    createdAt: u.createdAt || null,
    lastLogin: u.lastLogin || null
  }));
  res.json({ success: true, users, roles: db.roles || DEFAULT_ROLES });
});

app.post('/api/users', asyncRoute(async (req,res) => {
  const db = await getDB();
  const { name, username, email, role, password, phone, status } = req.body;

  if (!name || !name.trim()) {
    return res.status(400).json({ success: false, message: 'El nombre completo es obligatorio.' });
  }
  if (!username || !username.trim()) {
    return res.status(400).json({ success: false, message: 'El nombre de usuario es obligatorio.' });
  }
  if (!password || password.length < 4) {
    return res.status(400).json({ success: false, message: 'La contraseña debe tener mínimo 4 caracteres.' });
  }

  if (role === 'superadmin') {
    return res.status(400).json({ success: false, message: 'El rol de Super Administrador es exclusivo e irrepetible para el Dueño Principal.' });
  }

  const cleanUser = username.trim().toLowerCase();
  if (db.users.some(u => u.username.toLowerCase() === cleanUser)) {
    return res.status(400).json({ success: false, message: `El usuario "${username}" ya está registrado.` });
  }

  if(email && db.users.some(user=>user.email?.toLowerCase()===email.trim().toLowerCase())) domain.fail('El correo ya está registrado.');
  const { hash, salt } = hashPassword(password);
  const newUser = {
    id: 'usr-' + Date.now() + '-' + Math.random().toString(36).substring(2, 6),
    name: name.trim(),
    username: cleanUser,
    email: email ? email.trim() : '',
    role: role && db.roles && db.roles[role] ? role : 'comercial',
    passwordHash: hash,
    salt: salt,
    status: status === 'inactivo' ? 'inactivo' : 'activo',
    phone: phone ? phone.trim() : '',
    createdAt: new Date().toISOString(),
    lastLogin: null
  };

  db.users.push(newUser);
  await writeDB(db);

  res.status(201).json({
    success: true,
    message: 'Usuario creado exitosamente.',
    user: {
      id: newUser.id,
      name: newUser.name,
      username: newUser.username,
      email: newUser.email,
      role: newUser.role,
      status: newUser.status,
      phone: newUser.phone,
      createdAt: newUser.createdAt
    }
  });
}));

app.put('/api/users/:id', asyncRoute(async (req,res) => {
  const db = await getDB();
  const { id } = req.params;
  const idx = db.users.findIndex(u => u.id === id);

  if (idx === -1) {
    return res.status(404).json({ success: false, message: 'Usuario no encontrado.' });
  }

  const current = db.users[idx];

  // Protect superadmin from being demoted or deactivated
  if (current.role === 'superadmin' && req.body.status === 'inactivo') {
    return res.status(400).json({ success: false, message: 'No puedes desactivar la cuenta del Super Administrador Principal.' });
  }
  if (current.role === 'superadmin' && req.body.role && req.body.role !== 'superadmin') {
    return res.status(400).json({ success: false, message: 'No puedes cambiar el rol del Super Administrador Principal.' });
  }
  if (req.body.role === 'superadmin' && current.role !== 'superadmin') {
    return res.status(400).json({ success: false, message: 'No se puede ascender una cuenta regular al rol exclusivo de Super Administrador.' });
  }

  if (req.body.name) current.name = req.body.name.trim();
  if(req.body.email && db.users.some(user=>user.id!==id&&user.email?.toLowerCase()===req.body.email.trim().toLowerCase())) domain.fail('El correo ya está registrado.');
  if (req.body.email !== undefined) current.email = req.body.email.trim().toLowerCase();
  if (req.body.phone !== undefined) current.phone = req.body.phone.trim();
  if (req.body.status && current.role !== 'superadmin') {
    current.status = req.body.status;
    if (req.body.status === 'inactivo') {
      for (const [t, s] of activeSessions.entries()) {
        if (s.userId === current.id) activeSessions.delete(t);
      }
    }
  }
  if (req.body.role && db.roles && db.roles[req.body.role] && current.role !== 'superadmin') {
    current.role = req.body.role;
    for (const [t, s] of activeSessions.entries()) {
      if (s.userId === current.id) {
        s.role = req.body.role;
        s.roleData = db.roles[req.body.role];
        s.permissions = db.roles[req.body.role]?.permissions || {};
      }
    }
  }

  // Update password if provided
  if(req.body.password !== undefined && req.body.password.length < 4) domain.fail('La contraseña debe tener mínimo 4 caracteres.');
  if (req.body.password) {
    const { hash, salt } = hashPassword(req.body.password);
    current.passwordHash = hash;
    current.salt = salt;
    db.sessions=db.sessions.filter(session=>session.userId!==current.id);
  }

  await writeDB(db);

  res.json({
    success: true,
    message: 'Usuario actualizado exitosamente.',
    user: {
      id: current.id,
      name: current.name,
      username: current.username,
      email: current.email,
      role: current.role,
      status: current.status,
      phone: current.phone
    }
  });
}));

app.delete('/api/users/:id', asyncRoute(async (req,res) => {
  const db = await getDB();
  const { id } = req.params;
  const user = db.users.find(u => u.id === id);

  if (!user) {
    return res.status(404).json({ success: false, message: 'Usuario no encontrado.' });
  }

  if (user.role === 'superadmin' || user.username === 'superadmin') {
    return res.status(400).json({ success: false, message: 'Acción bloqueada: No se puede eliminar al Super Administrador Principal.' });
  }

  db.users = db.users.filter(u => u.id !== id);
  for (const [t, s] of activeSessions.entries()) {
    if (s.userId === id) activeSessions.delete(t);
  }
  await writeDB(db);

  res.json({ success: true, message: `Usuario "${user.name}" eliminado correctamente.` });
}));

// 5. Roles & Permissions Matrix
app.get('/api/roles', (req, res) => {
  const db = readDB();
  res.json({
    success: true,
    roles: db.roles || DEFAULT_ROLES,
    modules: [
      { id: 'dashboard', name: 'Bóveda & Dashboard', icon: '👑', desc: 'Resumen de bóveda, tasas del día y métricas principales' },
      { id: 'puro', name: 'Oro Puro 24K & Maquila', icon: '✨', desc: 'Granalla 24K, compras, maquilas y entregas a talleres' },
      { id: 'inventario', name: 'Inventario por Gramo', icon: '📦', desc: 'Stock físico de joyas 18K en bóveda, pesos y costos' },
      { id: 'despacho', name: 'Despacho & Balanza', icon: '⚖️', desc: 'Balanza digital, pesaje en caliente y armado de pedidos' },
      { id: 'joyerias', name: 'Joyerías (Clientes)', icon: '🏛️', desc: 'Directorio de clientes mayoristas, NIT y cupos de crédito' },
      { id: 'cartera-clientes', name: 'Cartera de Clientes', icon: '📑', desc: 'Límites, saldos en mora, histórico y estados de cuenta' },
      { id: 'proveedores', name: 'Proveedores & Talleres', icon: '🏭', desc: 'Directorio de talleres, compras e importaciones italianas' },
      { id: 'cxc', name: 'Cuentas por Cobrar (CxC)', icon: '📈', desc: 'Gestión de créditos, abonos en efectivo y retal 18K' },
      { id: 'cxp', name: 'Talleres & CxP', icon: '🔨', desc: 'Liquidación de manos de obra y oro fino en talleres' },
      { id: 'remisiones', name: 'Historial Remisiones', icon: '🧾', desc: 'Facturas de despacho, estado de remisiones e impresiones' },
      { id: 'metodos-pago', name: 'Métodos de Pago', icon: '💳', desc: 'Cuentas bancarias, cajas de bóveda y medios activos' },
      { id: 'cuadre-caja', name: 'Cuadre de Caja', icon: '💵', desc: 'Arqueo de fondos, balance de caja y movimientos' },
      { id: 'balance-general', name: 'Balance General NIIF', icon: '🏛️', desc: 'Activos, pasivos, patrimonio neto y ratios de solvencia' },
      { id: 'gastos-operativos', name: 'Gastos Operativos (OPEX)', icon: '📋', desc: 'Costos fijos, nómina, blindaje, pólizas y egresos' },
      { id: 'usuarios', name: 'Gestión de Usuarios & Roles', icon: '🛡️', desc: 'Personal, asignación de credenciales y matriz de permisos' }
    ]
  });
});

app.put('/api/roles', asyncRoute(async (req,res) => {
  const db = await getDB();
  const { roles } = req.body;

  if (!roles || typeof roles !== 'object') {
    return res.status(400).json({ success: false, message: 'Estructura de roles inválida.' });
  }

  domain.object(roles,'Roles');
  for(const [roleKey,role] of Object.entries(roles)) {
    if(!Object.hasOwn(DEFAULT_ROLES,roleKey)) domain.fail('Rol desconocido.');
    domain.object(role,'Rol'); domain.object(role.permissions,'Permisos');
    for(const [module,permissions] of Object.entries(role.permissions)) {
      if(!Object.hasOwn(DEFAULT_ROLES.superadmin.permissions,module)) domain.fail('Módulo desconocido.');
      domain.object(permissions,'Permisos del módulo');
      for(const [action,enabled] of Object.entries(permissions)) if(!['canView','canEdit','canDelete','canExport'].includes(action)||typeof enabled!=='boolean') domain.fail('Los permisos deben ser booleanos.');
    }
    if(role.color!==undefined&&!/^#[a-f\d]{6}$/i.test(role.color)) domain.fail('Color de rol inválido.');
    if(role.name!==undefined) domain.text(role.name,'Nombre del rol',{required:true});
    if(role.description!==undefined) domain.text(role.description,'Descripción del rol');
  }
  Object.keys(roles).forEach(rKey => {
    if (db.roles[rKey]) {
      if (rKey === 'superadmin') {
        db.roles[rKey].permissions = DEFAULT_ROLES.superadmin.permissions;
      } else if (roles[rKey].permissions) {
        db.roles[rKey].permissions = roles[rKey].permissions;
        if (roles[rKey].name) db.roles[rKey].name = roles[rKey].name;
        if (roles[rKey].color) db.roles[rKey].color = roles[rKey].color;
        if (roles[rKey].description) db.roles[rKey].description = roles[rKey].description;
      }
    }
  });

  await writeDB(db);

  for (const [token, sess] of activeSessions.entries()) {
    if (db.roles[sess.role]) {
      sess.roleData = db.roles[sess.role];
      sess.permissions = db.roles[sess.role].permissions || {};
    }
  }

  res.json({ success: true, message: 'Matriz de permisos actualizada exitosamente.', roles: db.roles });
}));

app.use('/api',(req,res)=>res.status(404).json({success:false,message:'Ruta no encontrada.'}));

// Global Error Handler Middleware
app.use((err, req, res, next) => {
  console.error('Unhandled server error:', err);
  if (res.headersSent) {
    return next(err);
  }
  const status=err.status || (err.type==='entity.parse.failed'?400:500);
  const diagTag = err.diagCode ? (err.diagDetail ? `${err.diagCode}:${err.diagDetail}` : err.diagCode) : (err.name || 'ERR');
  res.status(status).json({
    success: false,
    message: status<500 ? err.message : `No se pudo completar la operación (${diagTag}). Intenta nuevamente.`,
    error: process.env.NODE_ENV === 'development' ? err.message : undefined
  });
});

// Fallback to SPA index.html
app.use((req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

if (require.main === module && !process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`💎 Áurea Mayoristas ejecutándose en http://localhost:${PORT}`);
  });
}

module.exports = app;
