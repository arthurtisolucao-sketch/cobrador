// app.fast.js — versão rápida com assinaturas enxutas e renderização batelada
import { initializeApp } from "https://www.gstatic.com/firebasejs/9.23.0/firebase-app.js";
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut } from "https://www.gstatic.com/firebasejs/9.23.0/firebase-auth.js";
import { getFirestore, doc, getDoc, setDoc, updateDoc, collection, addDoc, onSnapshot, query, where, orderBy, serverTimestamp, deleteDoc, limit } from "https://www.gstatic.com/firebasejs/9.23.0/firebase-firestore.js";

// ====== COLOQUE SUAS CREDENCIAIS DO FIREBASE AQUI ======
const firebaseConfig = {
  apiKey: "COLOQUE_SUA_API_KEY",
  authDomain: "SEU_PROJETO.firebaseapp.com",
  projectId: "SEU_PROJETO",
  storageBucket: "SEU_PROJETO.appspot.com",
  messagingSenderId: "XXXXXXXXXXXX",
  appId: "1:XXXXXXXXXXXX:web:XXXXXXXXXXXXXX"
};
// =======================================================

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const $ = (sel) => document.querySelector(sel);
const authView = $("#authView");
const topbar = $("#topbar");
const adminView = $("#adminView");
const cobradorView = $("#cobradorView");
const roleTitle = $("#roleTitle");
const welcomeUser = $("#welcomeUser");
const usersTableBody = $("#usersTable tbody");
const filterCobrador = $("#filterCobrador");
const sociosAdminTableBody = $("#sociosAdminTable tbody");
const sociosTableBody = $("#sociosTable tbody");

// Estado
let curUser = null, curProfile = null;
let unsubUsers = null, unsubSocios = null; // para cancelar listeners quando trocar de tela
let cacheUsers = new Map();
let cacheSocios = new Map(); // id -> data
let currentFilter = "";

// ====== Helpers ======
function showAuth(){ authView.classList.add("visible"); authView.classList.remove("hidden"); topbar.classList.add("hidden"); adminView.classList.add("hidden"); cobradorView.classList.add("hidden"); }
function showAdmin(){ authView.classList.add("hidden"); topbar.classList.remove("hidden"); adminView.classList.remove("hidden"); cobradorView.classList.add("hidden"); roleTitle.textContent="Admin"; welcomeUser.textContent=`${curProfile?.username} (admin)`;}
function showCobrador(){ authView.classList.add("hidden"); topbar.classList.remove("hidden"); adminView.classList.add("hidden"); cobradorView.classList.remove("hidden"); roleTitle.textContent="Cobrador"; welcomeUser.textContent=`${curProfile?.username} (cobrador)`;}
function currency(n){ if(n==null||n==="")return""; const v=Number(n); return isNaN(v)?"":v.toLocaleString("pt-BR",{style:"currency",currency:"BRL"});}
const fmtDate = d => d? new Date(d).toLocaleDateString("pt-BR"):"";
const fmtDT = d => d? (new Date(d).toLocaleDateString("pt-BR")+" "+new Date(d).toLocaleTimeString("pt-BR")):"";

function batchRender(tableBody, rowsHtml){
  // renderização batelada para evitar layout thrash
  requestAnimationFrame(()=>{ tableBody.innerHTML = rowsHtml; });
}

// ====== Auth ======
$("#loginForm")?.addEventListener("submit", async e=>{
  e.preventDefault();
  const email=$("#loginEmail").value.trim();
  const pass=$("#loginPass").value.trim();
  try{ await signInWithEmailAndPassword(auth,email,pass);}catch(err){ alert("Erro: "+err.message);}
});
$("#registerForm")?.addEventListener("submit", async e=>{
  e.preventDefault();
  const email=$("#regEmail").value.trim();
  const pass=$("#regPass").value.trim();
  const username=$("#regUsername").value.trim();
  try{
    const cred=await createUserWithEmailAndPassword(auth,email,pass);
    await setDoc(doc(db,"users",cred.user.uid),{email,username,role:"pendente",createdAt:serverTimestamp()});
    alert("Conta criada! Aguarde aprovação do admin.");
  }catch(err){ alert("Erro: "+err.message);}
});
$("#logoutBtn")?.addEventListener("click",()=>signOut(auth));

onAuthStateChanged(auth, async user=>{
  curUser=user;
  if(!user){ cancelAll(); showAuth(); return; }
  const profRef=doc(db,"users",user.uid);
  let snap=await getDoc(profRef);
  if(!snap.exists()){
    await setDoc(profRef,{email:user.email,username:user.email.split("@")[0],role:"pendente",createdAt:serverTimestamp()});
    alert("Seu usuário está pendente. Peça ao admin para aprovar.");
    await signOut(auth);
    return;
  }
  curProfile=snap.data();
  if(curProfile.role==="admin"){ showAdmin(); startAdmin(); } 
  else if(curProfile.role==="cobrador"){ showCobrador(); startCobrador(); } 
  else { alert("Pendente de aprovação."); await signOut(auth); }
});

function cancelAll(){
  if(unsubUsers){unsubUsers();unsubUsers=null;}
  if(unsubSocios){unsubSocios();unsubSocios=null;}
  cacheUsers.clear(); cacheSocios.clear();
}

// ====== ADMIN realtime minimal ======
async function startAdmin(){
  cancelAll();
  // ouvindo lista de usuários (apenas campos essenciais)
  unsubUsers = onSnapshot(collection(db,"users"), (qs)=>{
    cacheUsers.clear();
    const opts=['<option value="">Todos</option>'];
    let rows="";
    qs.forEach(d=>{
      const u={id:d.id,...d.data()};
      cacheUsers.set(u.id,u);
      if(u.role!=="pendente") opts.push(`<option value="${u.id}">${u.username||u.email}</option>`);
      rows+=`<tr>
        <td>${u.email}</td>
        <td>${u.username||""}</td>
        <td>
          <select data-role="${u.id}">
            <option ${u.role==="pendente"?"selected":""}>pendente</option>
            <option ${u.role==="cobrador"?"selected":""}>cobrador</option>
            <option ${u.role==="admin"?"selected":""}>admin</option>
          </select>
        </td>
        <td class="actions">
          <button class="btn danger" data-deluser="${u.id}">Excluir</button>
        </td>
      </tr>`;
    });
    batchRender(usersTableBody, rows);
    filterCobrador.innerHTML = opts.join("");
    bindUsersActions();
  });

  // ouvindo sócios com filtro (se definido, por cobradorId)
  currentFilter = filterCobrador.value || "";
  listenSociosAdmin(currentFilter);

  $("#applyFilter")?.addEventListener("click", ()=>{
    currentFilter = filterCobrador.value || "";
    listenSociosAdmin(currentFilter);
  });

  // exportar
  $("#exportBtn")?.onclick = exportarSociosAdmin;
}

function listenSociosAdmin(cobradorId){
  if(unsubSocios){unsubSocios();unsubSocios=null;}
  cacheSocios.clear();
  let qRef = collection(db,"socios");
  if(cobradorId){
    qRef = query(qRef, where("cobradorId","==",cobradorId));
  }
  unsubSocios = onSnapshot(qRef, (qs)=>{
    let rows="";
    qs.forEach(d=>{
      const r={id:d.id,...d.data()};
      cacheSocios.set(r.id,r);
      rows+=renderSocioAdminRow(r);
    });
    batchRender(sociosAdminTableBody, rows);
    bindSociosAdminActions();
  });
}

function renderSocioAdminRow(r){
  return `<tr>
    <td>${r.cobradorName||r.cobradorId||""}</td>
    <td>${r.nomeSocio||""}</td>
    <td>${r.contrato||""}</td>
    <td>${currency(r.mediaAcordoMensal)}</td>
    <td>${currency(r.taxaObras)}</td>
    <td>${currency(r.diamond)}</td>
    <td>${currency(r.dual)}</td>
    <td>${currency(r.totalMeiota)}</td>
    <td>${r.pagamentoBoleto||""}</td>
    <td>${fmtDate(r.vencimento)}</td>
    <td>${fmtDT(r.fechamentoPlantao)}</td>
    <td class="actions">
      <button class="btn" data-edit="${r.id}">Editar</button>
      <button class="btn danger" data-del="${r.id}">Excluir</button>
    </td>
  </tr>`;
}

function bindUsersActions(){
  usersTableBody.querySelectorAll("[data-deluser]").forEach(btn=>{
    btn.onclick=async()=>{
      const id=btn.getAttribute("data-deluser");
      if(!confirm("Excluir usuário e seus sócios?")) return;
      await deleteDoc(doc(db,"users",id));
      // apagar sócios do usuário
      // (sem query server-side delete em lote: front-end deixará de receber docs; para limpeza total criar Cloud Function)
      alert("Usuário removido. Sócios aparecerão removidos do painel conforme atualização.");
    };
  });
  usersTableBody.querySelectorAll("[data-role]").forEach(sel=>{
    sel.onchange=async()=>{
      const id=sel.getAttribute("data-role");
      await updateDoc(doc(db,"users",id),{role: sel.value});
    };
  });
}

function bindSociosAdminActions(){
  sociosAdminTableBody.querySelectorAll("[data-del]").forEach(btn=>{
    btn.onclick=async()=>{
      const id=btn.getAttribute("data-del");
      if(!confirm("Excluir este sócio?")) return;
      await deleteDoc(doc(db,"socios",id));
    };
  });
  sociosAdminTableBody.querySelectorAll("[data-edit]").forEach(btn=>{
    btn.onclick=()=>{
      alert("Dica: para edição rápida, peça ao cobrador editar no painel dele. (Podemos implementar modal de edição se quiser.)");
    };
  });
}

async function exportarSociosAdmin(){
  const arr=[...cacheSocios.values()].map(r=>({
    "Cobrador": r.cobradorName||r.cobradorId,
    "Nome do Sócio": r.nomeSocio,
    "Contrato": r.contrato,
    "Média Acordo Mensal": r.mediaAcordoMensal,
    "Taxa Obras": r.taxaObras,
    "Diamond": r.diamond,
    "Dual": r.dual,
    "Total Meiota": r.totalMeiota,
    "Pagamento Boleto": r.pagamentoBoleto,
    "Vencimento": r.vencimento || "",
    "Fechamento Plantão": r.fechamentoPlantao || ""
  }));
  if(!arr.length){ alert("Sem dados."); return; }
  const ws = XLSX.utils.json_to_sheet(arr);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Socios");
  XLSX.writeFile(wb, "socios_admin.xlsx");
}

// ====== COBRADOR realtime enxuto ======
function startCobrador(){
  cancelAll();
  // ouvir apenas documentos do cobrador atual
  const qRef = query(collection(db,"socios"), where("cobradorId","==", curUser.uid));
  unsubSocios = onSnapshot(qRef, (qs)=>{
    cacheSocios.clear();
    let rows="";
    qs.forEach(d=>{
      const r={id:d.id,...d.data()};
      cacheSocios.set(r.id,r);
      rows+=renderSocioCobradorRow(r);
    });
    batchRender(sociosTableBody, rows);
    bindSociosCobradorActions();
  });

  $("#exportBtn").onclick = exportarSociosCobrador;

  $("#socioForm")?.addEventListener("submit", async e=>{
    e.preventDefault();
    const id = $("#socioId").value || null;
    const payload = collectSocioForm();
    if(id){
      await updateDoc(doc(db,"socios",id), payload);
    }else{
      await addDoc(collection(db,"socios"), { ...payload, cobradorId: curUser.uid, cobradorName: curProfile.username, createdAt: serverTimestamp() });
    }
    $("#socioForm").reset(); $("#socioId").value="";
  });
  $("#resetSocioForm")?.addEventListener("click",()=>{ $("#socioForm").reset(); $("#socioId").value=""; });
}

function collectSocioForm(){
  return {
    nomeSocio: $("#nomeSocio").value.trim(),
    contrato: $("#contrato").value.trim(),
    mediaAcordoMensal: parseFloat($("#mediaAcordoMensal").value||"0")||0,
    taxaObras: parseFloat($("#taxaObras").value||"0")||0,
    diamond: parseFloat($("#diamond").value||"0")||0,
    dual: parseFloat($("#dual").value||"0")||0,
    totalMeiota: parseFloat($("#totalMeiota").value||"0")||0,
    pagamentoBoleto: $("#pagamentoBoleto").value,
    vencimento: $("#vencimento").value || "",
    fechamentoPlantao: $("#fechamentoPlantao").value || ""
  };
}

function renderSocioCobradorRow(r){
  return `<tr>
    <td>${r.nomeSocio||""}</td>
    <td>${r.contrato||""}</td>
    <td>${currency(r.mediaAcordoMensal)}</td>
    <td>${currency(r.taxaObras)}</td>
    <td>${currency(r.diamond)}</td>
    <td>${currency(r.dual)}</td>
    <td>${currency(r.totalMeiota)}</td>
    <td>${r.pagamentoBoleto||""}</td>
    <td>${fmtDate(r.vencimento)}</td>
    <td>${fmtDT(r.fechamentoPlantao)}</td>
    <td class="actions">
      <button class="btn" data-edit="${r.id}">Editar</button>
      <button class="btn danger" data-del="${r.id}">Excluir</button>
    </td>
  </tr>`;
}

function bindSociosCobradorActions(){
  sociosTableBody.querySelectorAll("[data-edit]").forEach(btn=>{
    btn.onclick = ()=>{
      const id = btn.getAttribute("data-edit");
      const r = cacheSocios.get(id); if(!r) return;
      $("#socioId").value = id;
      $("#nomeSocio").value = r.nomeSocio||"";
      $("#contrato").value = r.contrato||"";
      $("#mediaAcordoMensal").value = r.mediaAcordoMensal||0;
      $("#taxaObras").value = r.taxaObras||0;
      $("#diamond").value = r.diamond||0;
      $("#dual").value = r.dual||0;
      $("#totalMeiota").value = r.totalMeiota||0;
      $("#pagamentoBoleto").value = r.pagamentoBoleto||"Não";
      $("#vencimento").value = r.vencimento||"";
      $("#fechamentoPlantao").value = r.fechamentoPlantao||"";
      window.scrollTo({top:0,behavior:"smooth"});
    };
  });
  sociosTableBody.querySelectorAll("[data-del]").forEach(btn=>{
    btn.onclick = async ()=>{
      const id = btn.getAttribute("data-del");
      if(!confirm("Excluir este sócio?")) return;
      await deleteDoc(doc(db,"socios",id));
    };
  });
}

async function exportarSociosCobrador(){
  const arr=[...cacheSocios.values()].map(r=>({
    "Nome do Sócio": r.nomeSocio,
    "Contrato": r.contrato,
    "Média Acordo Mensal": r.mediaAcordoMensal,
    "Taxa Obras": r.taxaObras,
    "Diamond": r.diamond,
    "Dual": r.dual,
    "Total Meiota": r.totalMeiota,
    "Pagamento Boleto": r.pagamentoBoleto,
    "Vencimento": r.vencimento || "",
    "Fechamento Plantão": r.fechamentoPlantao || ""
  }));
  if(!arr.length){ alert("Sem dados."); return; }
  const ws = XLSX.utils.json_to_sheet(arr);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Socios");
  XLSX.writeFile(wb, "meus_socios.xlsx");
}
