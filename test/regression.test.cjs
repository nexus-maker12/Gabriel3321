const {test,before,after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {fork} = require('node:child_process');
const {once} = require('node:events');
const {dateKey} = require('../lib/domain');
const root = path.resolve(__dirname,'..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'aurea-regression-'));
const dataFile = path.join(dir,'database.json');
const realDataPath=path.join(root,'data/database.json');
const originalData = fs.existsSync(realDataPath)?fs.readFileSync(realDataPath):null;
const digest = data=>crypto.createHash('sha256').update(data).digest('hex');
function fixtureUser(id,role,password) {
  const salt=crypto.randomBytes(16).toString('hex');
  return {id,username:id,name:id,role,status:'activo',email:id+'@example.test',salt,passwordHash:crypto.pbkdf2Sync(password,salt,1000,64,'sha512').toString('hex')};
}
fs.writeFileSync(dataFile,JSON.stringify({
  categories:[{id:'cat-nacional',name:'Nacional',slug:'nacional'},{id:'cat-italiano',name:'Italiano',slug:'italiano'}],
  rates:{oro18k_nacional_base:100,oro18k_italiano_base:150,oro24k_fino_benchmark:200,retal_oro18k_compra:50},
  users:[fixtureUser('owner','superadmin','AuditOwner-2026!'),fixtureUser('reader','auditor','Reader-2026!'),fixtureUser('manager','admin','Manager-2026!')]
}));
let child,base,token;
async function start() {
  child=fork(path.join(__dirname,'fixture-server.cjs'),[],{cwd:root,env:{...process.env,AUREA_STORAGE:'local',AUREA_DATA_FILE:dataFile},stdio:['ignore','ignore','pipe','ipc']});
  let errors='';child.stderr.on('data',data=>{errors+=data;});
  const info=await Promise.race([once(child,'message').then(([info])=>info),once(child,'exit').then(()=>{throw Error(errors||'Servidor terminado');}),new Promise((_,reject)=>{const timeout=setTimeout(()=>reject(Error('Timeout del servidor')),10000);timeout.unref();})]);
  base=`http://127.0.0.1:${info.port}`;
}
async function stop() { if(child?.connected){child.send('stop');await once(child,'exit');} }
async function api(url,method='GET',body,auth=token) {
  const res=await fetch(base+url,{method,headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+auth}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  return {status:res.status,data:await res.json()};
}
async function login(username='owner',password='AuditOwner-2026!') {return api('/api/auth/login','POST',{username,password},null);}
async function createClient(limit=50000) {const r=await api('/api/clients','POST',{tradeName:'Cliente '+crypto.randomUUID(),creditLimitPesos:limit});assert.equal(r.status,201,JSON.stringify(r.data));return r.data.client;}
async function createItem(weight=100,cost=100) {const r=await api('/api/items','POST',{name:'Lote de prueba',code:crypto.randomUUID(),category:'nacional',weightGrams:weight,costPerGram:cost});assert.equal(r.status,201,JSON.stringify(r.data));return r.data.item;}
async function createSupplier() {const r=await api('/api/suppliers','POST',{name:'Taller '+crypto.randomUUID(),manoDeObraPerGram:10});assert.equal(r.status,201);return r.data.supplier;}
const orderBody=(client,item,weight=10,price=200)=>({clientId:client.id,items:[{itemId:item.id,weightGrams:weight,pricePerGram:price}],paymentType:'Credito'});
before(async()=>{await start();const response=await login();assert.equal(response.status,200);token=response.data.token;});
after(async()=>{await stop();if(originalData)assert.equal(digest(fs.readFileSync(realDataPath)),digest(originalData),'Los datos originales no se modificaron');else assert.equal(fs.existsSync(realDataPath),false,'Las pruebas no crearon una base real');});

test('La API exige sesión para leer y escribir datos',async()=>{
  for(const url of ['/api/items','/api/clients','/api/users','/api/stats','/api/balance-general']) assert.equal((await api(url,'GET',undefined,null)).status,401);
  assert.equal((await api('/api/clients','POST',{tradeName:'Sin sesión'},null)).status,401);
  assert.equal((await api('/api/items','GET',undefined,'token-falso')).status,401);
});
test('El acceso no acepta contraseñas maestras y migra el hash antiguo',async()=>{
  assert.equal((await login('owner','admin123')).status,401);
  assert.equal((await login('owner','not-the-owner-password')).status,401);
  assert.match(JSON.parse(fs.readFileSync(dataFile)).users.find(u=>u.id==='owner').passwordHash,/^pbkdf2\$210000\$/);
});
test('Los permisos de solo lectura se verifican en el servidor',async()=>{
  const reader=(await login('reader','Reader-2026!')).data.token;
  assert.equal((await api('/api/items','GET',undefined,reader)).status,200);
  assert.equal((await api('/api/items','POST',{weightGrams:10,costPerGram:100},reader)).status,403);
  assert.equal((await api('/api/users','GET',undefined,reader)).status,403);
});
test('Un administrador no puede cambiar al propietario ni concederse permisos',async()=>{
  const manager=(await login('manager','Manager-2026!')).data.token;
  assert.equal((await api('/api/users/owner','PUT',{password:'Override-2026!'},manager)).status,403);
  assert.equal((await api('/api/roles','PUT',{roles:{}},manager)).status,403);
});
test('Rechaza números inválidos, infinitos y tipos incorrectos',async()=>{
  for(const value of [-1,'Infinity','NaN',null,{},true]) assert.equal((await api('/api/items','POST',{weightGrams:value,costPerGram:100})).status,400);
  assert.equal((await api('/api/clients','POST',{tradeName:123})).status,400);
  assert.equal((await api('/api/items','GET',undefined)).status,200);
  assert.equal((await api('/api/items?search[]=x')).status,400);
  assert.equal((await api('/api/orders','POST',{items:[null]})).status,400);
  assert.equal((await api('/api/orders','POST',{items:[1]})).status,400);
});
test('El cupo y la mano de obra cero se conservan',async()=>{
  assert.equal((await createClient(0)).creditLimitPesos,0);
  const r=await api('/api/suppliers','POST',{name:'Tarifa cero',manoDeObraPerGram:0});assert.equal(r.data.supplier.manoDeObraPerGram,0);
});
test('Una edición parcial conserva peso, costo, identidad y cartera',async()=>{
  const item=await createItem();const r=await api('/api/items/'+item.id,'PUT',{name:'Nuevo nombre',id:'cambiado'});
  assert.equal(r.data.item.id,item.id);assert.equal(r.data.item.weightGrams,100);assert.equal(r.data.item.costPerGram,100);
  const client=await createClient();const edited=await api('/api/clients/'+client.id,'PUT',{currentDebtPesos:99999,name:'Nombre corregido'});
  assert.equal(edited.data.client.currentDebtPesos,0);
});
test('Impide despachar más gramos que los disponibles, incluso en líneas duplicadas',async()=>{
  const client=await createClient(),item=await createItem(100);
  assert.equal((await api('/api/orders','POST',orderBody(client,item,101))).status,400);
  const body=orderBody(client,item,60);body.items.push({...body.items[0]});
  assert.equal((await api('/api/orders','POST',body)).status,400);
  assert.equal((await api('/api/items')).data.items.find(i=>i.id===item.id).weightGrams,100);
});
test('Las ventas concurrentes no venden dos veces las mismas existencias',async()=>{
  const client=await createClient(),item=await createItem(100);
  const result=await Promise.all([api('/api/orders','POST',orderBody(client,item,80)),api('/api/orders','POST',orderBody(client,item,80))]);
  assert.deepEqual(result.map(r=>r.status).sort(),[201,400]);
  assert.equal((await api('/api/items')).data.items.find(i=>i.id===item.id).weightGrams,20);
});
test('Rechaza lotes inexistentes, pesos negativos, precios cero y crédito sin cupo',async()=>{
  const client=await createClient(0),item=await createItem();
  assert.equal((await api('/api/orders','POST',orderBody(client,item))).status,400);
  for(const [weight,price] of [[-1,200],[10,0],[0.001,200]]) assert.equal((await api('/api/orders','POST',orderBody(client,item,weight,price))).status,400);
  assert.equal((await api('/api/orders','POST',orderBody(client,{id:'inexistente'}))).status,400);
});
test('Calcula la liquidación en el servidor e impide pagos superiores a la venta',async()=>{
  const client=await createClient(),item=await createItem();const body=orderBody(client,item);
  body.paymentDetail={cash:3000};assert.equal((await api('/api/orders','POST',body)).status,400);
  body.paymentDetail={cash:100,creditAmount:0};assert.equal((await api('/api/orders','POST',body)).status,400);
  body.paymentDetail={cash:100,scrapGoldGrams:2,scrapGoldRate:50,scrapGoldAmount:999999};
  const r=await api('/api/orders','POST',body);assert.equal(r.status,201);assert.equal(r.data.order.paymentDetail.scrapGoldAmount,100);assert.equal(r.data.order.paymentDetail.creditAmount,1800);
});
test('Abonar no permite aumentar la deuda ni abonar cero o valores inválidos',async()=>{
  const client=await createClient(),item=await createItem();await api('/api/orders','POST',orderBody(client,item));
  for(const amount of [-1,0,'NaN']) assert.equal((await api('/api/payments','POST',{type:'abono_cxc',entityId:client.id,amountPesos:amount})).status,400);
  const pay=await api('/api/payments','POST',{type:'abono_cxc',entityId:client.id,amountPesos:2000});assert.equal(pay.status,201);
  const orders=(await api('/api/orders')).data.orders;assert.equal(orders.find(o=>o.clientId===client.id).status,'Pagado');
});
test('El retal del despacho se registra una sola vez y aparece en inventario financiero',async()=>{
  const client=await createClient(),item=await createItem();const before=(await api('/api/balance-general')).data.activos.realizable.retalOro18kBoveda.grams;
  const body=orderBody(client,item);body.paymentDetail={cash:1500,scrapGoldGrams:10,scrapGoldRate:50};
  const r=await api('/api/orders','POST',body);assert.equal(r.status,201);assert.equal(r.data.client.currentDebtPesos,0);
  const balance=(await api('/api/balance-general')).data;assert.equal(balance.activos.realizable.retalOro18kBoveda.grams,before+10);
  assert.equal((await api('/api/payments')).data.payments.filter(p=>p.entityId===client.id).length,0);
});
test('Un abono mixto separa dinero de metal en el libro de caja',async()=>{
  const client=await createClient(),item=await createItem();await api('/api/orders','POST',orderBody(client,item));
  const result=await api('/api/payments','POST',{type:'abono_cxc',entityId:client.id,amountPesos:100,scrapGoldGrams:2,scrapGoldRate:50,paymentMethod:'Mixto (Efectivo + Oro)'});assert.equal(result.status,201);
  const ledger=(await api('/api/cuadre-caja')).data.items.filter(m=>m.sourceId===result.data.payment.id);
  assert.equal(ledger.length,2);assert.equal(ledger.find(m=>m.scrapGrams===0).amount,100);assert.equal(ledger.find(m=>m.scrapGrams===2).amount,100);
});
test('La recepción rechaza consumir metal que el taller no tiene',async()=>{
  const supplier=await createSupplier();assert.equal((await api('/api/puro/receive','POST',{supplierId:supplier.id,grams24kUsed:5,grams18kReceived:6,manoDeObraRate:10})).status,400);
  assert.equal((await api('/api/suppliers')).data.suppliers.find(s=>s.id===supplier.id).balanceDuePesos,0);
});
test('La mano de obra forma parte del pasivo y no se suma dos veces',async()=>{
  const supplier=await createSupplier();const before=(await api('/api/balance-general')).data.pasivos.total;
  const receipt=await api('/api/puro/receive','POST',{supplierId:supplier.id,grams18kReceived:10,grams24kUsed:0,manoDeObraRate:10});assert.equal(receipt.status,201);
  assert.equal((await api('/api/balance-general')).data.pasivos.total,before+100);
  const liabilities=(await api('/api/balance-general')).data.pasivos;assert.equal(liabilities.total,liabilities.proveedoresPesos+liabilities.manosDeObraTalleres);
  const payment=await api('/api/payments','POST',{type:'pago_cxp',entityId:supplier.id,amountPesos:100});assert.equal(payment.status,201);
  assert.equal((await api('/api/balance-general')).data.pasivos.total,before);
});
test('Los documentos históricos no quedan huérfanos al eliminar registros',async()=>{
  const client=await createClient(),item=await createItem();const body=orderBody(client,item);body.paymentType='Contado';await api('/api/orders','POST',body);
  assert.equal((await api('/api/clients/'+client.id,'DELETE',{})).status,400);
  assert.equal((await api('/api/items/'+item.id,'DELETE',{})).status,400);
  assert.equal((await api('/api/items/no-existe','DELETE',{})).status,404);
});
test('No convierte entradas de caja en gastos al usar otra ruta',async()=>{
  const movement=await api('/api/cash-movements','POST',{type:'ingreso',concept:'Aporte',amount:100,date:'2026-11-01'});assert.equal(movement.status,201);
  const id=movement.data.movement.id;
  assert.equal((await api('/api/gastos-operativos/'+id,'PUT',{amount:200})).status,400);
  assert.equal((await api('/api/gastos-operativos/'+id,'DELETE',{})).status,400);
});
test('Fechas y filtros usan Colombia y rechazan rangos invertidos',async()=>{
  assert.equal(dateKey('2026-11-04T02:00:00Z'),'2026-11-03');
  assert.equal((await api('/api/gastos-operativos?period=custom&startDate=2026-11-04&endDate=2026-11-01')).status,400);
  assert.equal((await api('/api/gastos-operativos','POST',{concept:'Fecha inválida',amount:100,date:'2026-02-31'})).status,400);
  assert.equal((await api('/api/gastos-operativos','POST',{concept:'Fecha inválida',amount:100,date:'2026-02-31T12:00:00Z'})).status,400);
});
test('Las rutas inexistentes devuelven JSON 404 y el JSON roto devuelve 400',async()=>{
  assert.equal((await api('/api/no-existe')).status,404);
  const broken=await fetch(base+'/api/items',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:'{'});assert.equal(broken.status,400);assert.equal((await broken.json()).success,false);
});
test('Los permisos solo aceptan valores booleanos',async()=>{
  assert.equal((await api('/api/roles','PUT',{roles:{comercial:{permissions:{inventario:{canEdit:'false'}}}}})).status,400);
});
test('Las categorías no pueden duplicar códigos ni cambiar los códigos base',async()=>{
  const cats=(await api('/api/categories')).data.categories;
  const national=cats.find(c=>c.slug==='nacional');
  assert.equal((await api('/api/categories/'+national.id,'PUT',{slug:'otro-codigo'})).status,400);
  const first=await api('/api/categories','POST',{name:'Categoría de prueba',slug:'prueba',badgeText:'Prueba'});assert.equal(first.status,201);
  const second=await api('/api/categories','POST',{name:'Otra categoría',slug:'otra',badgeText:'Otra'});assert.equal(second.status,201);
  assert.equal((await api('/api/categories/'+second.data.category.id,'PUT',{slug:first.data.category.slug})).status,400);
});
test('Las subcategorías conservan las base, permiten CRUD y actualizan lotes en cascada',async()=>{
  const baseList=(await api('/api/subcategories')).data.subcategories;
  for(const expected of ['Cadenas','Pulseras','Anillos','Dijes','Aretes','Gargantillas']) assert.ok(baseList.some(s=>s.name===expected));
  const created=await api('/api/subcategories','POST',{name:'Tobilleras',label:'Tobilleras 18K',description:'Oro fino'});
  assert.equal(created.status,201);
  assert.equal((await api('/api/subcategories','POST',{name:'tobilleras'})).status,400);
  const subId=created.data.subcategory.id;
  const lot=await api('/api/items','POST',{name:'Lote Tobillera',category:'nacional',subcategory:'Tobilleras',weightGrams:10,costPerGram:100});
  assert.equal(lot.status,201);
  const renamed=await api('/api/subcategories/'+subId,'PUT',{name:'Esclavas',label:'Esclavas 18K'});
  assert.equal(renamed.status,200);
  assert.equal((await api('/api/items')).data.items.find(i=>i.id===lot.data.item.id).subcategory,'Esclavas');
  const removed=await api('/api/subcategories/'+subId,'DELETE');
  assert.equal(removed.status,200);
  const remaining=(await api('/api/subcategories')).data.subcategories;
  assert.equal((await api('/api/items')).data.items.find(i=>i.id===lot.data.item.id).subcategory,remaining[0].name);
  for(const s of remaining.slice(1)) assert.equal((await api('/api/subcategories/'+s.id,'DELETE')).status,200);
  assert.equal((await api('/api/subcategories/'+remaining[0].id,'DELETE')).status,400);
});
test('Reintentar un despacho con la misma clave no duplica venta ni existencias',async()=>{
  const client=await createClient(),item=await createItem();const body=orderBody(client,item);
  const key=crypto.randomUUID();
  const send=async payload=>{const response=await fetch(base+'/api/orders',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,'Idempotency-Key':key},body:JSON.stringify(payload)});return{status:response.status,data:await response.json()};};
  const first=await send(body),second=await send(body);assert.equal(first.status,201);assert.equal(second.status,200);assert.equal(first.data.order.id,second.data.order.id);
  assert.equal((await api('/api/items')).data.items.find(i=>i.id===item.id).weightGrams,90);
  assert.equal((await send({...body,notes:'Otra operación'})).status,409);
});
test('Reintentar un abono con la misma clave no cobra dos veces',async()=>{
  const client=await createClient(),item=await createItem();await api('/api/orders','POST',orderBody(client,item));
  const body={type:'abono_cxc',entityId:client.id,amountPesos:100},key=crypto.randomUUID();
  for(let i=0;i<2;i++){const res=await fetch(base+'/api/payments',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,'Idempotency-Key':key},body:JSON.stringify(body)});assert.equal(res.status,i?200:201);}
  assert.equal((await api('/api/clients')).data.clients.find(c=>c.id===client.id).currentDebtPesos,1900);
});
test('Un pago parcial actualiza el saldo de la remisión',async()=>{
  const client=await createClient(),item=await createItem();const order=await api('/api/orders','POST',orderBody(client,item));
  await api('/api/payments','POST',{type:'abono_cxc',entityId:client.id,amountPesos:500});
  const updated=(await api('/api/orders')).data.orders.find(o=>o.id===order.data.order.id);assert.equal(updated.outstandingAmount,1500);assert.equal(updated.status,'Parcial');
});
test('No permite un pago de retal a proveedor sin existencias suficientes',async()=>{
  const supplier=await createSupplier();await api('/api/puro/receive','POST',{supplierId:supplier.id,grams18kReceived:100,manoDeObraRate:100});
  assert.equal((await api('/api/payments','POST',{type:'pago_cxp',entityId:supplier.id,amountPesos:0,scrapGoldGrams:100,scrapGoldRate:50})).status,400);
});
test('La sesión persiste al reiniciar y cerrar sesión invalida el token',async()=>{
  const session=(await login('reader','Reader-2026!')).data.token;
  await stop();await start();
  assert.equal((await api('/api/auth/me','GET',undefined,session)).status,200);
  assert.equal((await api('/api/auth/logout','POST',{},session)).status,200);
  assert.equal((await api('/api/auth/me','GET',undefined,session)).status,401);
});
test('Cambiar contraseña invalida las sesiones antiguas',async()=>{
  const r=await api('/api/users/reader','PUT',{password:'NewReader-2026!'});assert.equal(r.status,200);
  assert.equal((await login('reader','Reader-2026!')).status,401);
  assert.equal((await login('reader','NewReader-2026!')).status,200);
});
test('Acepta líneas del carrito con subtotal, subtotalCost y margen (incluyendo margen negativo)',async()=>{
  const client=await createClient(),item=await createItem();
  const res=await api('/api/orders','POST',{
    clientId:client.id,
    items:[{itemId:item.id,code:item.code,name:item.name,category:item.category,weightGrams:5,costPerGram:100,pricePerGram:80,subtotal:400,subtotalCost:500,margin:-100}],
    paymentType:'Contado',
    paymentDetail:{cash:400,transfer:0,scrapGoldGrams:0,scrapGoldRate:0,scrapGoldAmount:0,creditAmount:0}
  });
  assert.equal(res.status,201);
  assert.equal(res.data.order.totalAmount,400);
  assert.equal(res.data.order.grossMargin,-100);
});
test('Permite editar y reversar compras de puro 24K respetando stock entregado',async()=>{
  const pur=await api('/api/puro/purchase','POST',{grams:50,costPerGram:300,supplierName:'Fundición Test',invoiceRef:'F-1'});
  assert.equal(pur.status,201);
  const pid=pur.data.purchase.id;
  const edited=await api('/api/puro/purchase/'+pid,'PUT',{grams:60,costPerGram:310,totalCost:18600,invoiceRef:'F-2'});
  assert.equal(edited.status,200);
  assert.equal(edited.data.newPuroStock,60);
  const sup=await createSupplier();
  assert.equal((await api('/api/puro/deliver','POST',{supplierId:sup.id,grams24k:40})).status,201);
  assert.equal((await api('/api/puro/purchase/'+pid,'DELETE')).status,400);
  const delivId=(await api('/api/puro')).data.puro.deliveries[0].id;
  assert.equal((await api('/api/puro/delivery/'+delivId,'DELETE')).status,200);
  const reversed=await api('/api/puro/purchase/'+pid,'DELETE');
  assert.equal(reversed.status,200);
  assert.equal(reversed.data.newPuroStock,0);
});
test('Permite editar y reversar entregas y recepciones de maquila actualizando taller e inventario',async()=>{
  await api('/api/puro/purchase','POST',{grams:100,costPerGram:300});
  const sup=await createSupplier();
  const deliv=await api('/api/puro/deliver','POST',{supplierId:sup.id,grams24k:40,notes:'Entrega inicial'});
  assert.equal(deliv.status,201);
  const did=deliv.data.delivery.id;
  const edDeliv=await api('/api/puro/delivery/'+did,'PUT',{supplierId:sup.id,grams24k:50,notes:'Ajuste entrega'});
  assert.equal(edDeliv.status,200);
  assert.equal(edDeliv.data.supplier.puroInHandsGrams,50);
  assert.equal((await api('/api/puro')).data.puro.stockGrams,50);

  const rec=await api('/api/puro/receive','POST',{supplierId:sup.id,grams18kReceived:20,grams24kUsed:15,category:'nacional',subcategory:'Cadenas',name:'Cadena Maquila',manoDeObraRate:100});
  assert.equal(rec.status,201);
  const rid=rec.data.delivery.id;
  const itemId=rec.data.item.id;
  const edRec=await api('/api/puro/delivery/'+rid,'PUT',{grams18kReceived:25,grams24kUsed:20,category:'nacional',subcategory:'Pulseras',name:'Pulsera Maquila',manoDeObraRate:120});
  assert.equal(edRec.status,200);
  assert.equal(edRec.data.supplier.puroInHandsGrams,30);
  assert.equal(edRec.data.supplier.balanceManoDeObra,3000);
  assert.equal(edRec.data.item.weightGrams,25);

  const client=await createClient();
  const ord=await api('/api/orders','POST',orderBody(client,{id:itemId},5,500));
  assert.equal(ord.status,201);
  assert.equal((await api('/api/puro/delivery/'+rid,'DELETE')).status,400);

  const rec2=await api('/api/puro/receive','POST',{supplierId:sup.id,grams18kReceived:10,grams24kUsed:5,manoDeObraRate:100});
  assert.equal(rec2.status,201);
  const revRec=await api('/api/puro/delivery/'+rec2.data.delivery.id,'DELETE');
  assert.equal(revRec.status,200);
  const supAfter=(await api('/api/suppliers')).data.suppliers.find(s=>s.id===sup.id);
  assert.equal(supAfter.puroInHandsGrams,30);
  assert.equal(supAfter.balanceManoDeObra,3000);
});
test('Permite editar saldos de clientes y proveedores mediante endpoints dedicados',async()=>{
  const client=await createClient(),item=await createItem();
  const order=await api('/api/orders','POST',orderBody(client,item));
  assert.equal(order.status,201);
  const balCli=await api('/api/clients/'+client.id+'/balance','PUT',{currentDebtPesos:500});
  assert.equal(balCli.status,200);
  assert.equal(balCli.data.client.currentDebtPesos,500);
  const updatedOrder=(await api('/api/orders')).data.orders.find(o=>o.id===order.data.order.id);
  assert.equal(updatedOrder.outstandingAmount,500);

  const sup=await createSupplier();
  const balSup=await api('/api/suppliers/'+sup.id+'/balance','PUT',{puroInHandsGrams:12.5,balanceManoDeObra:4000,balanceDuePesos:5500,balanceDueGrams:1.2});
  assert.equal(balSup.status,200);
  assert.equal(balSup.data.supplier.puroInHandsGrams,12.5);
  assert.equal(balSup.data.supplier.balanceManoDeObra,4000);
  assert.equal(balSup.data.supplier.balanceDuePesos,5500);
  assert.equal(balSup.data.supplier.balanceDueGrams,1.2);
  const lowered=await api('/api/suppliers/'+sup.id+'/balance','PUT',{balanceDuePesos:2000});
  assert.equal(lowered.status,200);
  assert.equal(lowered.data.supplier.balanceDuePesos,2000);
  assert.equal(lowered.data.supplier.balanceManoDeObra,2000);
  assert.equal((await api('/api/suppliers/'+sup.id+'/balance','PUT',{balanceManoDeObra:5000,balanceDuePesos:3000})).status,400);
});
test('Conserva casos borde en compras de puro, recepciones con M.O. cero y edición sin vaciar requeridos',async()=>{
  const sup=await createSupplier();
  const pur=await api('/api/puro/purchase','POST',{grams:10,costPerGram:300,totalCost:3050,supplierId:sup.id});
  assert.equal(pur.status,201);
  assert.equal(pur.data.purchase.totalCost,3050);
  const clearedSup=await api('/api/puro/purchase/'+pur.data.purchase.id,'PUT',{grams:10,costPerGram:300,supplierId:''});
  assert.equal(clearedSup.status,200);
  assert.equal(clearedSup.data.purchase.supplierName,'Proveedor de Oro Fino');

  await api('/api/puro/deliver','POST',{supplierId:sup.id,grams24k:10});
  await api('/api/suppliers/'+sup.id+'/balance','PUT',{balanceManoDeObra:1000,balanceDuePesos:1000});
  const recZero=await api('/api/puro/receive','POST',{supplierId:sup.id,grams18kReceived:5,grams24kUsed:4,manoDeObraRate:0});
  assert.equal(recZero.status,201);
  const revZero=await api('/api/puro/delivery/'+recZero.data.delivery.id,'DELETE');
  assert.equal(revZero.status,200);
  const supAfter=(await api('/api/suppliers')).data.suppliers.find(s=>s.id===sup.id);
  assert.equal(supAfter.balanceManoDeObra,1000);

  const item=await createItem();
  const edItem=await api('/api/items/'+item.id,'PUT',{code:'',name:''});
  assert.equal(edItem.status,200);
  assert.equal(edItem.data.item.code,item.code);
  assert.equal(edItem.data.item.name,item.name);

  const client=await createClient();
  const edCli=await api('/api/clients/'+client.id,'PUT',{name:'',tradeName:''});
  assert.equal(edCli.status,200);
  assert.equal(edCli.data.client.name,client.name);
  assert.equal(edCli.data.client.tradeName,client.tradeName);
});

test('Reversa ventas (despachos) y pagos CxC/CxP desde Caja devolviendo inventario, saldos y retal',async()=>{
  const getRetal=async()=>(await api('/api/balance-general')).data.activos.realizable.retalOro18kBoveda.grams;
  const retalBefore=await getRetal();
  const client=await createClient(100000);
  const item=await createItem(100,100);
  const sup=await createSupplier();
  const scrapSpend=Math.round((retalBefore+15)*100)/100;
  const supMo=Math.round(scrapSpend*50)+2000;
  const supTotal=supMo+500;
  await api('/api/suppliers/'+sup.id+'/balance','PUT',{balanceManoDeObra:supMo,balanceDuePesos:supTotal,balanceDueGrams:20});

  const ord=await api('/api/orders','POST',{
    clientId:client.id,
    items:[{itemId:item.id,weightGrams:20,pricePerGram:200}],
    paymentDetail:{cash:500,transfer:500,scrapGoldGrams:10,scrapGoldRate:50,creditAmount:2500}
  });
  assert.equal(ord.status,201);
  const orderId=ord.data.order.id;

  const payCxc=await api('/api/payments','POST',{
    type:'abono_cxc',
    entityId:client.id,
    amountPesos:1000,
    scrapGoldGrams:10,
    scrapGoldRate:50,
    paymentMethod:'Mixto'
  });
  assert.equal(payCxc.status,201);
  const payCxcId=payCxc.data.payment.id;

  const payCxp=await api('/api/payments','POST',{
    type:'pago_cxp',
    entityId:sup.id,
    amountPesos:1500,
    scrapGoldGrams:scrapSpend,
    scrapGoldRate:50,
    paymentMethod:'Mixto'
  });
  assert.equal(payCxp.status,201);
  const payCxpId=payCxp.data.payment.id;

  // Verify ledger sourceType + sourceId tags and cash movement
  const mov=await api('/api/cash-movements','POST',{type:'egreso',category:'Gasto Operativo',concept:'Flete prueba',amount:300});
  assert.equal(mov.status,201);
  const ledger=(await api('/api/cuadre-caja')).data.items;
  assert.ok(ledger.some(e=>e.sourceType==='order'&&e.sourceId===orderId));
  assert.ok(ledger.some(e=>e.sourceType==='payment'&&e.sourceId===payCxcId));
  assert.ok(ledger.some(e=>e.sourceType==='payment'&&e.sourceId===payCxpId));
  assert.ok(ledger.some(e=>e.sourceType==='cash_movement'&&e.sourceId===mov.data.movement.id));

  // RBAC: reader cannot DELETE orders or payments
  const readerLogin=await login('reader','NewReader-2026!');
  assert.equal(readerLogin.status,200);
  assert.equal((await api('/api/orders/'+orderId,'DELETE',undefined,readerLogin.data.token)).status,403);
  assert.equal((await api('/api/payments/'+payCxcId,'DELETE',undefined,readerLogin.data.token)).status,403);

  // Blocked while retal received is spent (remaining retal is 5g < 10g)
  assert.equal((await api('/api/orders/'+orderId,'DELETE')).status,400);
  assert.equal((await api('/api/payments/'+payCxcId,'DELETE')).status,400);

  // Reverse pago_cxp -> restores supplier balanceDuePesos, balanceManoDeObra, balanceDueGrams and retal stock
  const revCxp=await api('/api/payments/'+payCxpId,'DELETE');
  assert.equal(revCxp.status,200);
  const avgIt=(await api('/api/stats')).data.stats.averages.promedioItaliano;
  const supAfter=(await api('/api/suppliers')).data.suppliers.find(s=>s.id===sup.id);
  assert.equal(supAfter.balanceDuePesos,supTotal);
  assert.equal(supAfter.balanceManoDeObra,supMo);
  assert.equal(supAfter.balanceDueGrams,avgIt>0?Math.round(supTotal/avgIt*100)/100:0);
  assert.equal(await getRetal(),Math.round((retalBefore+20)*100)/100);

  // Still cannot reverse order before reversing abono_cxc (credit 2500 > debt 1000)
  assert.equal((await api('/api/orders/'+orderId,'DELETE')).status,400);

  // Reverse abono_cxc -> restores client debt to 2500, lastPaymentDate to null & recalculates order balance
  assert.equal((await api('/api/clients')).data.clients.find(c=>c.id===client.id).lastPaymentDate,dateKey());
  const avgNat=(await api('/api/stats')).data.stats.averages.promedioNacional;
  const revCxc=await api('/api/payments/'+payCxcId,'DELETE');
  assert.equal(revCxc.status,200);
  const cliMid=(await api('/api/clients')).data.clients.find(c=>c.id===client.id);
  assert.equal(cliMid.currentDebtPesos,2500);
  assert.equal(cliMid.currentDebtGrams,avgNat>0?Math.round(2500/avgNat*100)/100:0);
  assert.equal(cliMid.lastPaymentDate,null);
  const ordMid=(await api('/api/orders')).data.orders.find(o=>o.id===orderId);
  assert.equal(ordMid.outstandingAmount,2500);
  assert.equal(ordMid.status,'Parcial');

  // Reverse order -> returns 20g to item, resets client debt to 0, removes from cuadre-caja
  const revOrd=await api('/api/orders/'+orderId,'DELETE');
  assert.equal(revOrd.status,200);
  assert.equal(revOrd.data.restoredGrams,20);
  const itemAfter=(await api('/api/items')).data.items.find(i=>i.id===item.id);
  assert.equal(itemAfter.weightGrams,100);
  const cliAfter=(await api('/api/clients')).data.clients.find(c=>c.id===client.id);
  assert.equal(cliAfter.currentDebtPesos,0);
  assert.equal(cliAfter.currentDebtGrams,0);
  assert.equal(await getRetal(),retalBefore);
  const ledgerAfter=(await api('/api/cuadre-caja')).data.items;
  assert.ok(!ledgerAfter.some(e=>e.sourceId===orderId||e.sourceId===payCxcId||e.sourceId===payCxpId));
});

test('Aisla permisos RBAC entre reversión CxC y CxP al usar DELETE /api/payments/:id',async()=>{
  const roles=(await api('/api/roles')).data.roles;
  const cajeroPerms=JSON.parse(JSON.stringify(roles.cajero.permissions));
  for(const mod of Object.keys(cajeroPerms)){
    cajeroPerms[mod]={canView:false,canEdit:false,canDelete:false,canExport:false};
  }
  cajeroPerms.cxc={canView:true,canEdit:true,canDelete:true,canExport:false};
  assert.equal((await api('/api/roles','PUT',{roles:{cajero:{permissions:cajeroPerms}}})).status,200);

  const uRes=await api('/api/users','POST',{name:'Solo CxC',username:'solocxc',role:'cajero',password:'SoloCxc-2026!'});
  assert.equal(uRes.status,201);
  const cxcToken=(await login('solocxc','SoloCxc-2026!')).data.token;

  const client=await createClient(50000),item=await createItem(50,100),sup=await createSupplier();
  await api('/api/suppliers/'+sup.id+'/balance','PUT',{balanceManoDeObra:1000,balanceDuePesos:1000});
  await api('/api/orders','POST',orderBody(client,item,5,200));
  const payCxc=await api('/api/payments','POST',{type:'abono_cxc',entityId:client.id,amountPesos:200});
  const payCxp=await api('/api/payments','POST',{type:'pago_cxp',entityId:sup.id,amountPesos:200});
  assert.equal(payCxc.status,201);
  assert.equal(payCxp.status,201);

  assert.equal((await api('/api/payments/'+payCxp.data.payment.id,'DELETE',undefined,cxcToken)).status,403);
  assert.equal((await api('/api/payments/'+payCxc.data.payment.id,'DELETE',undefined,cxcToken)).status,200);
});

test('Balance General calcula utilidad bruta, gastos OPEX, utilidad neta y retiros sin contar inyecciones de capital',async()=>{
  const before=(await api('/api/balance-general')).data.resultados;
  const client=await createClient(100000),item=await createItem(50,100);

  // Venta de 10g: costo = 1000, venta = 2500 -> utilidad bruta +1500
  const ord=await api('/api/orders','POST',{clientId:client.id,items:[{itemId:item.id,weightGrams:10,pricePerGram:250}],paymentType:'Contado',paymentDetail:{cash:2500}});
  assert.equal(ord.status,201);

  // Inyección de capital: no debe sumarse a la utilidad
  assert.equal((await api('/api/cash-movements','POST',{type:'ingreso',category:'Inyección de Capital',concept:'Aporte socio',amount:50000})).status,201);

  // Ingreso operativo extraordinario: sí suma a la utilidad neta (+400)
  assert.equal((await api('/api/cash-movements','POST',{type:'ingreso',category:'Cobro Extraordinario',concept:'Servicio fundición',amount:400})).status,201);

  // Gasto operativo: resta de la utilidad neta (-300)
  assert.equal((await api('/api/cash-movements','POST',{type:'egreso',category:'Gasto Operativo',concept:'Mensajería',amount:300})).status,201);

  // Retiro de utilidades: descuenta utilidad retenida sin restar utilidad neta (-200)
  assert.equal((await api('/api/cash-movements','POST',{type:'egreso',category:'Retiro de Utilidades',concept:'Distribución socios',amount:200})).status,201);

  const after=(await api('/api/balance-general')).data;
  const r=after.resultados;
  assert.equal(r.totalSalesVolume-before.totalSalesVolume,2500);
  assert.equal(r.totalCostOfGoodsSold-before.totalCostOfGoodsSold,1000);
  assert.equal(r.grossProfit-before.grossProfit,1500);
  assert.equal(r.otherOperatingIncome-before.otherOperatingIncome,400);
  assert.equal(r.operatingExpenses-before.operatingExpenses,300);
  assert.equal(r.netProfit-before.netProfit,1600);
  assert.equal(r.profitWithdrawals-before.profitWithdrawals,200);
  assert.equal(r.retainedEarnings-before.retainedEarnings,1400);
  assert.equal(after.patrimonio.netProfit,r.netProfit);
  assert.equal(after.patrimonio.retainedEarnings,r.retainedEarnings);
  assert.ok(Number.isFinite(r.avgProfitPerGram) && Number.isFinite(r.grossMarginPct) && Number.isFinite(r.netMarginPct));
  if(after.patrimonio.netWorth>=r.retainedEarnings){
    assert.equal(after.patrimonio.initialCapitalContribution+r.retainedEarnings,after.patrimonio.netWorth);
  }
});

test('Desglosa mano de obra de maquila dentro de la utilidad bruta sin descontarla doble',async()=>{
  const before=(await api('/api/balance-general')).data.resultados;
  await api('/api/puro/purchase','POST',{grams:50,costPerGram:200});
  const sup=await createSupplier();
  await api('/api/puro/deliver','POST',{supplierId:sup.id,grams24k:30});
  const rec=await api('/api/puro/receive','POST',{supplierId:sup.id,grams18kReceived:20,grams24kUsed:15,manoDeObraRate:25});
  assert.equal(rec.status,201);
  const lot=rec.data.item;
  assert.equal(lot.manoDeObraPerGram,25);

  const client=await createClient(100000);
  const ord=await api('/api/orders','POST',{clientId:client.id,items:[{itemId:lot.id,weightGrams:10,pricePerGram:300}],paymentType:'Contado',paymentDetail:{cash:3000}});
  assert.equal(ord.status,201);

  const r=(await api('/api/balance-general')).data.resultados;
  assert.equal(r.totalManoDeObraSold-before.totalManoDeObraSold,250);
  assert.equal(r.totalMetalCostOfGoodsSold+r.totalManoDeObraSold,r.totalCostOfGoodsSold);
  assert.equal(r.totalSalesVolume-r.totalMetalCostOfGoodsSold-r.totalManoDeObraSold,r.grossProfit);
});

test('Permite editar remisiones actualizando inventario, cartera del cliente y Cuadre de Caja',async()=>{
  const cli1=await createClient(100000),cli2=await createClient(100000);
  const item=await createItem(100,100);
  const ord=await api('/api/orders','POST',{
    clientId:cli1.id,
    items:[{itemId:item.id,weightGrams:20,pricePerGram:200}],
    paymentDetail:{cash:1000,transfer:0,scrapGoldGrams:0,scrapGoldRate:50}
  });
  assert.equal(ord.status,201);
  const oid=ord.data.order.id;

  // Edit weight 20 -> 30, price 200 -> 250 (total 7500), cash 1000 -> 2000 (credit 5500)
  const ed1=await api('/api/orders/'+oid,'PUT',{
    clientId:cli1.id,
    items:[{itemId:item.id,weightGrams:30,pricePerGram:250}],
    paymentDetail:{cash:2000,transfer:500,scrapGoldGrams:0,scrapGoldRate:50},
    notes:'Ajuste de peso y precio'
  });
  assert.equal(ed1.status,200);
  assert.equal(ed1.data.order.totalAmount,7500);
  assert.equal(ed1.data.order.outstandingAmount,5000);
  assert.equal((await api('/api/items')).data.items.find(i=>i.id===item.id).weightGrams,70);
  const cli1Mid=(await api('/api/clients')).data.clients.find(c=>c.id===cli1.id);
  assert.equal(cli1Mid.currentDebtPesos,5000);

  // Move remision to cli2 -> cli1 debt returns to 0, cli2 debt becomes 5000
  const ed2=await api('/api/orders/'+oid,'PUT',{clientId:cli2.id});
  assert.equal(ed2.status,200);
  assert.equal((await api('/api/clients')).data.clients.find(c=>c.id===cli1.id).currentDebtPesos,0);
  assert.equal((await api('/api/clients')).data.clients.find(c=>c.id===cli2.id).currentDebtPesos,5000);

  // Reject over-selling inventory (> 100g available) and payment exceeding total
  assert.equal((await api('/api/orders/'+oid,'PUT',{items:[{itemId:item.id,weightGrams:120,pricePerGram:250}]})).status,400);
  assert.equal((await api('/api/orders/'+oid,'PUT',{paymentDetail:{cash:9000,transfer:0,scrapGoldGrams:0,scrapGoldRate:50}})).status,400);

  // RBAC: reader cannot PUT orders
  const readerTok=(await login('reader','NewReader-2026!')).data.token;
  assert.equal((await api('/api/orders/'+oid,'PUT',{notes:'Intento'},readerTok)).status,403);
});

test('Valida permisos de remisiones, abonos/retal previos y lotes inactivos al editar remisiones',async()=>{
  // Role with ONLY remisiones view+edit can read /api/clients and edit orders
  const roles=(await api('/api/roles')).data.roles;
  const remPerms=JSON.parse(JSON.stringify(roles.cajero.permissions));
  for(const mod of Object.keys(remPerms)){
    remPerms[mod]={canView:false,canEdit:false,canDelete:false,canExport:false};
  }
  remPerms.remisiones={canView:true,canEdit:true,canDelete:false,canExport:false};
  assert.equal((await api('/api/roles','PUT',{roles:{cajero:{permissions:remPerms}}})).status,200);
  const uRem=await api('/api/users','POST',{name:'Solo Remisiones',username:'solorem',role:'cajero',password:'SoloRem-2026!'});
  assert.equal(uRem.status,201);
  const remTok=(await login('solorem','SoloRem-2026!')).data.token;
  assert.equal((await api('/api/clients','GET',undefined,remTok)).status,200);

  const cli1=await createClient(100000),cli2=await createClient(100000);
  const sup=await createSupplier();
  const item=await createItem(80,100),inactiveItem=await createItem(30,100);
  assert.equal((await api('/api/items/'+inactiveItem.id,'PUT',{status:'inactivo'})).status,200);

  // Create order with 10g scrap received and 4000 credit
  const retalNow=(await api('/api/balance-general')).data.activos.realizable.retalOro18kBoveda.grams;
  const ord=await api('/api/orders','POST',{
    clientId:cli1.id,
    items:[{itemId:item.id,weightGrams:25,pricePerGram:200}],
    paymentDetail:{cash:500,transfer:0,scrapGoldGrams:10,scrapGoldRate:50}
  });
  assert.equal(ord.status,201);
  const oid=ord.data.order.id;

  // remisiones-only user can edit order
  assert.equal((await api('/api/orders/'+oid,'PUT',{notes:'Editado por remisiones'},remTok)).status,200);

  // Reject adding inactive item not previously on the order
  assert.equal((await api('/api/orders/'+oid,'PUT',{items:[{itemId:inactiveItem.id,weightGrams:5,pricePerGram:200}]})).status,400);

  // Pay off 3500 of cli1 debt -> remaining debt 500 < oldCredit (4000) -> block client move or excessive credit reduction
  assert.equal((await api('/api/payments','POST',{type:'abono_cxc',entityId:cli1.id,amountPesos:3500})).status,201);
  assert.equal((await api('/api/orders/'+oid,'PUT',{clientId:cli2.id})).status,400);
  assert.equal((await api('/api/orders/'+oid,'PUT',{paymentDetail:{cash:4500,transfer:0,scrapGoldGrams:10,scrapGoldRate:50}})).status,400);

  // Spend all available retal so reducing scrapGoldGrams fails 400
  const spendGrams=Math.round((retalNow+10)*100)/100;
  await api('/api/suppliers/'+sup.id+'/balance','PUT',{balanceManoDeObra:Math.round(spendGrams*50)+1000,balanceDuePesos:Math.round(spendGrams*50)+1000});
  assert.equal((await api('/api/payments','POST',{type:'pago_cxp',entityId:sup.id,amountPesos:0,scrapGoldGrams:spendGrams,scrapGoldRate:50})).status,201);
  assert.equal((await api('/api/orders/'+oid,'PUT',{paymentDetail:{cash:1000,transfer:0,scrapGoldGrams:2,scrapGoldRate:50}})).status,400);
});

test('Despacho en modalidad Cambio por Oro Puro 24K (Bóveda) + Mano de Obra: creación, arqueo, edición y reverso',async()=>{
  const cli=await createClient(50000000);
  const sup=await createSupplier();
  const item=await createItem(100,250000);

  const puroBeforeRes=await api('/api/puro');
  const puroBeforeGrams=Number(puroBeforeRes.data.puro.stockGrams)||0;
  const cuadreBefore=(await api('/api/cuadre-caja')).data.summary.inflowsBreakdown;
  const balBefore=(await api('/api/balance-general')).data;

  // Despacho 40g 18K (costo $10.000.000): cliente entrega 30g Puro 24K @ $380.000/g ($11.400.000 -> Bóveda)
  // + M.O. cobrada $25.000/g ($1.000.000): paga $400.000 efectivo y $600.000 queda a crédito CxC
  const created=await api('/api/orders','POST',{
    clientId:cli.id,
    settlementMode:'puro_mo',
    items:[{itemId:item.id,weightGrams:40,pricePerGram:300000}],
    paymentDetail:{
      cash:400000,
      transfer:0,
      scrapGoldGrams:0,
      scrapGoldRate:0,
      puroGoldGrams:30,
      puroGoldRate:380000,
      manoDeObraChargeRate:25000,
      manoDeObraChargeAmount:1000000,
      creditAmount:600000
    },
    notes:'Cambio por fino + mano de obra'
  });
  assert.equal(created.status,201);
  const ord=created.data.order;
  assert.equal(ord.settlementMode,'puro_mo');
  assert.equal(ord.paymentType,'Cambio Puro + M.O.');
  assert.equal(ord.totalAmount,12400000);
  assert.equal(ord.totalCostAmount,10000000);
  assert.equal(ord.grossMargin,2400000);
  assert.equal(ord.paymentDetail.puroGoldGrams,30);
  assert.equal(ord.paymentDetail.puroGoldAmount,11400000);
  assert.equal(ord.paymentDetail.manoDeObraChargeAmount,1000000);
  assert.equal(ord.paymentDetail.creditAmount,600000);
  assert.equal(ord.status,'Parcial');

  // Bóveda Puro 24K aumentó en +30g y lote 18K bajó a 60g
  const puroMid=await api('/api/puro');
  assert.equal(Number(puroMid.data.puro.stockGrams),Math.round((puroBeforeGrams+30)*100)/100);
  assert.equal((await api('/api/items')).data.items.find(i=>i.id===item.id).weightGrams,60);
  assert.equal((await api('/api/clients')).data.clients.find(c=>c.id===cli.id).currentDebtPesos,600000);

  // Cuadre de Caja: registra Puro 24K recibido sin inflar transferencias bancarias
  const cuadreAfter=(await api('/api/cuadre-caja')).data.summary.inflowsBreakdown;
  assert.equal(cuadreAfter.cash-(cuadreBefore.cash||0),400000);
  assert.equal(cuadreAfter.transfer-(cuadreBefore.transfer||0),0);
  assert.equal(cuadreAfter.puroGold-(cuadreBefore.puroGold||0),11400000);
  assert.equal(Math.round((cuadreAfter.puroGoldGrams-(cuadreBefore.puroGoldGrams||0))*100)/100,30);

  // Balance General: suma 30g a Bóveda Puro 24K y NO duplica Oro Puro en Activos Disponibles
  const balAfter=(await api('/api/balance-general')).data;
  assert.equal(
    Math.round((balAfter.activos.realizable.oroPuro24kBoveda.grams-balBefore.activos.realizable.oroPuro24kBoveda.grams)*100)/100,
    30
  );
  assert.equal(
    balAfter.activos.disponible.cuentas.some(acc=>acc.name.toLowerCase().includes('puro')),
    false
  );

  // Editar remisión: cambia Puro recibido a 32g y M.O. total a $1.200.000 (crédito sube a $800.000)
  const edited=await api('/api/orders/'+ord.id,'PUT',{
    settlementMode:'puro_mo',
    paymentDetail:{
      cash:400000,
      transfer:0,
      scrapGoldGrams:0,
      scrapGoldRate:0,
      puroGoldGrams:32,
      puroGoldRate:380000,
      manoDeObraChargeRate:30000,
      manoDeObraChargeAmount:1200000
    }
  });
  assert.equal(edited.status,200);
  assert.equal(edited.data.order.totalAmount,13360000);
  assert.equal(edited.data.order.grossMargin,3360000);
  assert.equal(edited.data.order.paymentDetail.creditAmount,800000);
  assert.equal(Number((await api('/api/puro')).data.puro.stockGrams),Math.round((puroBeforeGrams+32)*100)/100);
  assert.equal((await api('/api/clients')).data.clients.find(c=>c.id===cli.id).currentDebtPesos,800000);

  // No permite mezclar Retal 18K dentro de settlementMode: 'puro_mo'
  const mixErr=await api('/api/orders','POST',{
    clientId:cli.id,
    settlementMode:'puro_mo',
    items:[{itemId:item.id,weightGrams:10,pricePerGram:300000}],
    paymentDetail:{cash:0,transfer:0,scrapGoldGrams:5,scrapGoldRate:200000,puroGoldGrams:7.5,puroGoldRate:380000,manoDeObraChargeAmount:200000}
  });
  assert.equal(mixErr.status,400);

  // Entregar todo el stock 24K a taller -> intentar reversar la remisión debe fallar con 400
  const stockNow=Number((await api('/api/puro')).data.puro.stockGrams);
  const deliv=await api('/api/puro/deliver','POST',{supplierId:sup.id,grams24k:stockNow,notes:'Entrega prueba bloqueo'});
  assert.equal(deliv.status,201);
  assert.equal((await api('/api/orders/'+ord.id,'DELETE')).status,400);

  // Reversar la entrega al taller; cambiar modalidad puro_mo -> normal sin enviar paymentDetail devuelve los 32g de Puro 24K
  assert.equal((await api('/api/puro/delivery/'+deliv.data.delivery.id,'DELETE')).status,200);
  const toNormal=await api('/api/orders/'+ord.id,'PUT',{settlementMode:'normal'});
  assert.equal(toNormal.status,200);
  assert.equal(toNormal.data.order.settlementMode,'normal');
  assert.equal(toNormal.data.order.paymentDetail.puroGoldGrams,0);
  assert.equal(toNormal.data.order.totalAmount,12000000);
  assert.equal(Number((await api('/api/puro')).data.puro.stockGrams),puroBeforeGrams);

  // Reversar la remisión -> todo vuelve al estado inicial
  const rev=await api('/api/orders/'+ord.id,'DELETE');
  assert.equal(rev.status,200);
  assert.equal(rev.data.puroReverted,0);
  assert.equal(Number((await api('/api/puro')).data.puro.stockGrams),puroBeforeGrams);
  assert.equal((await api('/api/items')).data.items.find(i=>i.id===item.id).weightGrams,100);
  assert.equal((await api('/api/clients')).data.clients.find(c=>c.id===cli.id).currentDebtPesos,0);
});

test('Gestión dinámica de métodos de pago: estadísticas, libro por medio, cascada al renombrar, unificación, eliminación y clasificación contable',async()=>{
  const cuadreBefore=(await api('/api/cuadre-caja')).data.summary.inflowsBreakdown;

  // 1. Crear cuenta bancaria personalizada, caja personalizada (sin la palabra "efectivo"/"caja") y método vacío para borrar
  const pmBank=await api('/api/payment-methods','POST',{
    name:'Cuenta Fredy Test',
    type:'Transferencia',
    bank:'Bancolombia',
    accountType:'Corriente',
    accountNumber:'123-456789-01'
  });
  assert.equal(pmBank.status,201);

  const pmBox=await api('/api/payment-methods','POST',{
    name:'Bóveda Norte',
    type:'Efectivo',
    cashLocation:'Sede Norte',
    currency:'COP'
  });
  assert.equal(pmBox.status,201);

  const pmUnused=await api('/api/payment-methods','POST',{
    name:'Cuenta Sin Uso',
    type:'Transferencia',
    bank:'Davivienda'
  });
  assert.equal(pmUnused.status,201);

  // Rechazar nombre duplicado (insensible a mayúsculas)
  assert.equal((await api('/api/payment-methods','POST',{name:'cuenta fredy test',type:'Transferencia'})).status,400);

  // 2. Despacho usando cashMethod y transferMethod explícitos + abono CxC + compra Puro 24K + gasto OPEX
  const cli=await createClient(20000000);
  const item=await createItem(50,200000);
  const ord=await api('/api/orders','POST',{
    clientId:cli.id,
    items:[{itemId:item.id,weightGrams:20,pricePerGram:300000}],
    paymentDetail:{
      cash:1000000,
      transfer:2000000,
      cashMethod:'Bóveda Norte',
      transferMethod:'Cuenta Fredy Test',
      scrapGoldGrams:0,
      scrapGoldRate:0,
      creditAmount:3000000
    }
  });
  assert.equal(ord.status,201);

  const abn=await api('/api/payments','POST',{
    type:'abono_cxc',
    entityId:cli.id,
    amountPesos:500000,
    paymentMethod:'Cuenta Fredy Test',
    reference:'TRF-PM-01'
  });
  assert.equal(abn.status,201);

  const pur=await api('/api/puro/purchase','POST',{
    grams:1,
    costPerGram:350000,
    totalCost:350000,
    paymentMethod:'Cuenta Fredy Test',
    invoiceRef:'FP-PM-01'
  });
  assert.equal(pur.status,201);

  const mov=await api('/api/cash-movements','POST',{
    type:'egreso',
    category:'Gasto Operativo',
    concept:'Mensajería asegurada prueba PM',
    amount:100000,
    method:'Bóveda Norte'
  });
  assert.equal(mov.status,201);

  // 3. Verificar resumen y libro individual de cada método
  const pmsRes=await api('/api/payment-methods');
  assert.equal(pmsRes.status,200);
  const bankSummary=pmsRes.data.paymentMethods.find(m=>m.id===pmBank.data.paymentMethod.id);
  const boxSummary=pmsRes.data.paymentMethods.find(m=>m.id===pmBox.data.paymentMethod.id);
  assert.equal(bankSummary.stats.totalIn,2500000);
  assert.equal(bankSummary.stats.totalOut,350000);
  assert.equal(bankSummary.stats.balance,2150000);
  assert.equal(bankSummary.stats.txCount,3);

  assert.equal(boxSummary.stats.totalIn,1000000);
  assert.equal(boxSummary.stats.totalOut,100000);
  assert.equal(boxSummary.stats.balance,900000);
  assert.equal(boxSummary.stats.txCount,2);

  const ledgerBank=await api('/api/payment-methods/ledger?method='+encodeURIComponent('Cuenta Fredy Test'));
  assert.equal(ledgerBank.status,200);
  assert.equal(ledgerBank.data.summary.totalIn,2500000);
  assert.equal(ledgerBank.data.summary.totalOut,350000);
  assert.equal(ledgerBank.data.items.length,3);

  // 4. Cuadre de Caja y Balance General clasifican "Bóveda Norte" como caja/efectivo por su ficha
  const cuadreMid=(await api('/api/cuadre-caja')).data.summary.inflowsBreakdown;
  assert.equal(cuadreMid.cash-(cuadreBefore.cash||0),1000000);
  assert.equal(cuadreMid.transfer-(cuadreBefore.transfer||0),2500000);

  const balMid=(await api('/api/balance-general')).data;
  const boxAccount=balMid.activos.disponible.cuentas.find(c=>c.name==='Bóveda Norte');
  const bankAccount=balMid.activos.disponible.cuentas.find(c=>c.name==='Cuenta Fredy Test');
  assert.equal(boxAccount?.type,'caja');
  assert.equal(boxAccount?.balance,900000);
  assert.equal(bankAccount?.type,'banco');
  assert.equal(bankAccount?.balance,2150000);

  // 5. Renombrar "Cuenta Fredy Test" -> "Cuenta Principal Renombrada": cascada en órdenes, abonos y compras de puro
  const renamed=await api('/api/payment-methods/'+pmBank.data.paymentMethod.id,'PUT',{
    name:'Cuenta Principal Renombrada',
    bank:'Bancolombia'
  });
  assert.equal(renamed.status,200);
  assert.equal(renamed.data.renamedMovements.totalUpdated,3);

  const afterRenameList=await api('/api/payment-methods');
  const renamedSummary=afterRenameList.data.paymentMethods.find(m=>m.id===pmBank.data.paymentMethod.id);
  assert.equal(renamedSummary.name,'Cuenta Principal Renombrada');
  assert.equal(renamedSummary.stats.totalIn,2500000);
  assert.equal(renamedSummary.stats.totalOut,350000);
  assert.equal(afterRenameList.data.unregisteredMethods.some(u=>u.name==='Cuenta Fredy Test'),false);

  // 6. Unificar movimiento histórico desde método ad-hoc hacia "Bóveda Norte"
  const adhocMov=await api('/api/cash-movements','POST',{
    type:'ingreso',
    category:'Cobro Extraordinario',
    concept:'Reembolso caja menor histórico',
    amount:250000,
    method:'Caja Menor Antigua'
  });
  assert.equal(adhocMov.status,201);
  assert.equal((await api('/api/payment-methods')).data.unregisteredMethods.some(u=>u.name==='Caja Menor Antigua'),true);

  const unified=await api('/api/payment-methods/reassign','POST',{
    fromName:'Caja Menor Antigua',
    toName:'Bóveda Norte',
    registerIfMissing:false
  });
  assert.equal(unified.status,200);
  assert.equal(unified.data.reassignment.updatedMovements,1);
  assert.equal(unified.data.unregisteredMethods.some(u=>u.name==='Caja Menor Antigua'),false);
  assert.equal(unified.data.paymentMethods.find(m=>m.id===pmBox.data.paymentMethod.id).stats.balance,1150000);

  // 7. Eliminar: bloquea con 400 si tiene movimientos y permite 200 si no tiene movimientos
  assert.equal((await api('/api/payment-methods/'+pmBank.data.paymentMethod.id,'DELETE')).status,400);
  assert.equal((await api('/api/payment-methods/'+pmUnused.data.paymentMethod.id,'DELETE')).status,200);

  // 8. Cuenta con la palabra "Metales" registrada como Transferencia se clasifica como banco (no metal físico)
  const pmMetales=await api('/api/payment-methods','POST',{name:'Cuenta Metales Charles',type:'Transferencia',bank:'Bancolombia'});
  assert.equal(pmMetales.status,201);
  const movMetales=await api('/api/cash-movements','POST',{type:'ingreso',category:'Cobro Extraordinario',concept:'Ingreso Cuenta Metales',amount:150000,method:'Cuenta Metales Charles'});
  assert.equal(movMetales.status,201);
  const balMet=(await api('/api/balance-general')).data;
  const metAccount=balMet.activos.disponible.cuentas.find(c=>c.name==='Cuenta Metales Charles');
  assert.equal(metAccount?.type,'banco');
  assert.equal(metAccount?.balance,150000);

  // 9. Validaciones: rechazar cambio de tipo a Credito/Retal si tiene movimientos, y rechazar reasignaciones inválidas/reservadas
  assert.equal((await api('/api/payment-methods/'+pmMetales.data.paymentMethod.id,'PUT',{type:'Retal Oro'})).status,400);
  assert.equal((await api('/api/payment-methods/reassign','POST',{fromName:'Cuenta Metales Charles',toName:'No Existe',registerIfMissing:false})).status,400);
  assert.equal((await api('/api/payment-methods/reassign','POST',{fromName:'Cuenta Metales Charles',toName:'Retal de Oro 18K (Pago en Metal Físico)',registerIfMissing:true,type:'Transferencia'})).status,400);
  assert.equal((await api('/api/payment-methods/reassign','POST',{fromName:'Retal de Oro 18K (Pago en Metal Físico)',toName:'Bóveda Norte',registerIfMissing:false})).status,400);

  // 10. RBAC: rol comercial (solo despacho, sin metodos-pago ni cuadre-caja) no accede al libro por medio ni recibe balances globales
  assert.equal((await api('/api/users','POST',{name:'Comercial PM',username:'compm',role:'comercial',password:'ComPm-2026!'})).status,201);
  const comTok=(await login('compm','ComPm-2026!')).data.token;
  assert.equal((await api('/api/payment-methods/ledger?method='+encodeURIComponent('Bóveda Norte'),'GET',undefined,comTok)).status,403);
  const comPms=await api('/api/payment-methods','GET',undefined,comTok);
  assert.equal(comPms.status,200);
  assert.equal(comPms.data.totals,undefined);
  assert.equal(comPms.data.unregisteredMethods,undefined);
  assert.equal(comPms.data.paymentMethods.some(m=>m.name==='Bóveda Norte'),true);
});

test('Abonos a proveedor permiten sobrepago con Saldo a Favor, consumo automático y reversión contable',async()=>{
  const sup=await createSupplier();
  // Deuda inicial de $1.400.000
  const initBal=await api('/api/suppliers/'+sup.id+'/balance','PUT',{balanceManoDeObra:1400000,balanceDuePesos:1400000});
  assert.equal(initBal.status,200);
  const bgBefore=(await api('/api/balance-general')).data;
  assert.equal(bgBefore.activos.total-bgBefore.pasivos.total,bgBefore.patrimonio.netWorth);

  // Abonar $1.500.000 -> deuda pasa a $0 y quedan $100.000 como Saldo a Favor
  const pay1=await api('/api/payments','POST',{type:'pago_cxp',entityId:sup.id,amountPesos:1500000,paymentMethod:'Efectivo'});
  assert.equal(pay1.status,201);
  assert.equal(pay1.data.payment.debtReduced,1400000);
  assert.equal(pay1.data.payment.creditAdded,100000);
  assert.equal(pay1.data.entity.balanceDuePesos,0);
  assert.equal(pay1.data.entity.balanceManoDeObra,0);
  assert.equal(pay1.data.entity.creditBalancePesos,100000);

  // Balance General mantiene patrimonio intacto reflejando los $100.000 en Activos Exigibles (Anticipos Proveedores)
  const bgAfterPay=(await api('/api/balance-general')).data;
  assert.equal(bgAfterPay.activos.exigible.anticiposProveedoresPesos,100000);
  assert.equal(bgAfterPay.patrimonio.netWorth,bgBefore.patrimonio.netWorth);
  assert.equal(bgAfterPay.activos.total-bgAfterPay.pasivos.total,bgAfterPay.patrimonio.netWorth);

  // No permite eliminar proveedor mientras tenga Saldo a Favor
  assert.equal((await api('/api/suppliers/'+sup.id,'DELETE')).status,400);

  // Nueva recepción de maquila por $250.000 M.O. (10g x $25.000) consume automáticamente los $100.000 a favor y deja $150.000 netos
  const rec=await api('/api/puro/receive','POST',{supplierId:sup.id,grams18kReceived:10,grams24kUsed:0,manoDeObraRate:25000,name:'Lote Anticipo'});
  assert.equal(rec.status,201);
  assert.equal(rec.data.delivery.creditApplied,100000);
  assert.equal(rec.data.supplier.creditBalancePesos,0);
  assert.equal(rec.data.supplier.balanceManoDeObra,150000);
  assert.equal(rec.data.supplier.balanceDuePesos,150000);

  // Editar la recepción a 2g x $25.000 ($50.000 total) restaura $50.000 de Saldo a Favor y deja deuda en $0
  const editedRec=await api('/api/puro/delivery/'+rec.data.delivery.id,'PUT',{grams18kReceived:2,grams24kUsed:0,manoDeObraRate:25000});
  assert.equal(editedRec.status,200);
  assert.equal(editedRec.data.delivery.creditApplied,50000);
  assert.equal(editedRec.data.supplier.creditBalancePesos,50000);
  assert.equal(editedRec.data.supplier.balanceDuePesos,0);

  // Reversar recepción restaura los $100.000 completos de Saldo a Favor
  assert.equal((await api('/api/puro/delivery/'+rec.data.delivery.id,'DELETE')).status,200);
  const supAfterDelRec=(await api('/api/suppliers')).data.suppliers.find(s=>s.id===sup.id);
  assert.equal(supAfterDelRec.creditBalancePesos,100000);
  assert.equal(supAfterDelRec.balanceDuePesos,0);

  // Reversar el pago de $1.500.000 elimina los $100.000 a favor y restaura la deuda original de $1.400.000
  assert.equal((await api('/api/payments/'+pay1.data.payment.id,'DELETE')).status,200);
  const supAfterRevPay=(await api('/api/suppliers')).data.suppliers.find(s=>s.id===sup.id);
  assert.equal(supAfterRevPay.creditBalancePesos,0);
  assert.equal(supAfterRevPay.balanceDuePesos,1400000);
  assert.equal(supAfterRevPay.balanceManoDeObra,1400000);

  // Validar que clientes (abono_cxc) también soportan sobrepago con Saldo a Favor, descuento en próximo despacho y reversión contable
  const cli=await createClient();
  const item=await createItem(100);
  const ord1=await api('/api/orders','POST',orderBody(cli,item,10,200)); // $2.000 deuda
  assert.equal(ord1.status,201);
  const bgCliBefore=(await api('/api/balance-general')).data;

  // Cliente paga $2.500 sobre deuda de $2.000 -> $0 deuda, $500 Saldo a Favor
  const payCli=await api('/api/payments','POST',{type:'abono_cxc',entityId:cli.id,amountPesos:2500,paymentMethod:'Efectivo'});
  assert.equal(payCli.status,201);
  assert.equal(payCli.data.payment.debtReduced,2000);
  assert.equal(payCli.data.payment.creditAdded,500);
  assert.equal(payCli.data.entity.currentDebtPesos,0);
  assert.equal(payCli.data.entity.creditBalancePesos,500);

  const bgCliAfterPay=(await api('/api/balance-general')).data;
  assert.equal(bgCliAfterPay.pasivos.anticiposClientesPesos,500);
  assert.equal(bgCliAfterPay.patrimonio.netWorth,bgCliBefore.patrimonio.netWorth);
  assert.equal(bgCliAfterPay.activos.total-bgCliAfterPay.pasivos.total,bgCliAfterPay.patrimonio.netWorth);

  // Nuevo despacho a crédito de $1.000 consume los $500 a favor y deja $500 netos en cartera
  const ord2=await api('/api/orders','POST',orderBody(cli,item,5,200));
  assert.equal(ord2.status,201);
  assert.equal(ord2.data.order.clientCreditApplied,500);
  assert.equal(ord2.data.order.paymentDetail.creditAmount,500);
  assert.equal(ord2.data.order.outstandingAmount,500);
  assert.equal(ord2.data.client.creditBalancePesos,0);
  assert.equal(ord2.data.client.currentDebtPesos,500);

  // Reversar ord2 restaura los $500 de Saldo a Favor del cliente
  assert.equal((await api('/api/orders/'+ord2.data.order.id,'DELETE')).status,200);
  const cliAfterRevOrd=(await api('/api/clients')).data.clients.find(c=>c.id===cli.id);
  assert.equal(cliAfterRevOrd.creditBalancePesos,500);
  assert.equal(cliAfterRevOrd.currentDebtPesos,0);

  // Reversar el pago de $2.500 quita los $500 a favor y restaura la deuda de $2.000
  assert.equal((await api('/api/payments/'+payCli.data.payment.id,'DELETE')).status,200);
  const cliAfterRevPay=(await api('/api/clients')).data.clients.find(c=>c.id===cli.id);
  assert.equal(cliAfterRevPay.creditBalancePesos,0);
  assert.equal(cliAfterRevPay.currentDebtPesos,2000);
});

test('Transferencias internas mueven saldo entre cuentas/caja sin alterar gastos OPEX ni utilidad',async()=>{
  const pmCaja=await api('/api/payment-methods','POST',{name:'Caja Fuerte Test',type:'Efectivo'});
  const pmBanco=await api('/api/payment-methods','POST',{name:'Banco Prueba Test',type:'Transferencia',bank:'Bancolombia'});
  assert.equal(pmCaja.status,201);
  assert.equal(pmBanco.status,201);

  // Ingreso inicial de $1.000.000 en Caja Fuerte Test
  assert.equal((await api('/api/cash-movements','POST',{type:'ingreso',category:'Inyección de Capital',concept:'Base Caja',amount:1000000,method:'Caja Fuerte Test'})).status,201);

  const bgBefore=(await api('/api/balance-general')).data;
  const gastosBefore=(await api('/api/gastos-operativos')).data.summary.totalExpenses;

  // Validaciones de transferencia
  assert.equal((await api('/api/cash-movements/transfer','POST',{fromMethod:'Caja Fuerte Test',toMethod:'Caja Fuerte Test',amount:100000})).status,400);
  assert.equal((await api('/api/cash-movements/transfer','POST',{fromMethod:'Caja Fuerte Test',toMethod:'Banco Prueba Test',amount:0})).status,400);
  assert.equal((await api('/api/cash-movements/transfer','POST',{fromMethod:'Caja Fuerte Test',toMethod:'Crédito Mayorista (Plazo Pactado)',amount:100000})).status,400);

  // Traslado válido de $350.000 de Caja Fuerte Test -> Banco Prueba Test
  const trf=await api('/api/cash-movements/transfer','POST',{fromMethod:'Caja Fuerte Test',toMethod:'Banco Prueba Test',amount:350000,reference:'TRF-TEST-1'});
  assert.equal(trf.status,201);
  assert.ok(trf.data.transferGroupId);

  const pmsAfter=(await api('/api/payment-methods')).data.paymentMethods;
  assert.equal(pmsAfter.find(m=>m.name==='Caja Fuerte Test').stats.balance,650000);
  assert.equal(pmsAfter.find(m=>m.name==='Banco Prueba Test').stats.balance,350000);

  // No debe aparecer como gasto operativo ni cambiar utilidad/activos totales
  const gastosAfter=(await api('/api/gastos-operativos')).data;
  assert.equal(gastosAfter.summary.totalExpenses,gastosBefore);
  assert.equal(gastosAfter.expenses.some(e=>e.transferGroupId===trf.data.transferGroupId),false);
  assert.equal((await api('/api/gastos-operativos/'+trf.data.outflow.id,'DELETE')).status,400);

  const bgAfter=(await api('/api/balance-general')).data;
  assert.equal(bgAfter.activos.disponible.total,bgBefore.activos.disponible.total);
  assert.equal(bgAfter.resultados.operatingExpenses,bgBefore.resultados.operatingExpenses);
  assert.equal(bgAfter.resultados.otherOperatingIncome,bgBefore.resultados.otherOperatingIncome);
  assert.equal(bgAfter.resultados.netProfit,bgBefore.resultados.netProfit);

  // Reversar un lado de la transferencia elimina ambos lados y restaura los saldos
  assert.equal((await api('/api/cash-movements/'+trf.data.outflow.id,'DELETE')).status,200);
  const pmsRev=(await api('/api/payment-methods')).data.paymentMethods;
  assert.equal(pmsRev.find(m=>m.name==='Caja Fuerte Test').stats.balance,1000000);
  assert.equal(pmsRev.find(m=>m.name==='Banco Prueba Test').stats.balance,0);
});
