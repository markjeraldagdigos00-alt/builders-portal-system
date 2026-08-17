const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');

const app = express();
app.use(cors());
app.use(express.json());

// Render PostgreSQL Connection
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false
});

// Awtomatikong paglikha ng Tables sa Database
async function initDB() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        full_name VARCHAR(100) NOT NULL,
        role VARCHAR(20) DEFAULT 'worker',
        position VARCHAR(50),
        daily_rate DECIMAL(10, 2) DEFAULT 500.00,
        pin_code VARCHAR(10) UNIQUE,
        qr_code VARCHAR(50) UNIQUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS attendance (
        id SERIAL PRIMARY KEY,
        user_id INT REFERENCES users(id) ON DELETE CASCADE,
        date DATE DEFAULT CURRENT_DATE,
        time_in TIMESTAMP,
        time_out TIMESTAMP,
        overtime_hours DECIMAL(4, 2) DEFAULT 0.00,
        status VARCHAR(20) DEFAULT 'Present'
      );

      CREATE TABLE IF NOT EXISTS inventory (
        id SERIAL PRIMARY KEY,
        item_name VARCHAR(100) NOT NULL,
        category VARCHAR(50),
        quantity INT DEFAULT 0,
        unit VARCHAR(20)
      );

      CREATE TABLE IF NOT EXISTS vale_requests (
        id SERIAL PRIMARY KEY,
        user_id INT REFERENCES users(id) ON DELETE CASCADE,
        amount DECIMAL(10, 2) NOT NULL,
        status VARCHAR(20) DEFAULT 'Approved'
      );
    `);

    const userCheck = await pool.query('SELECT count(*) FROM users');
    if (parseInt(userCheck.rows[0].count) === 0) {
      await pool.query(`
        INSERT INTO users (full_name, role, position, daily_rate, pin_code, qr_code) VALUES
        ('Admin Manager', 'admin', 'Site Supervisor', 1200.00, '9999', 'ADMIN-9999'),
        ('Juan Dela Cruz', 'worker', 'Mason', 650.00, '1111', 'WORKER-1111'),
        ('Pedro Penduko', 'worker', 'Carpenter', 600.00, '2222', 'WORKER-2222');

        INSERT INTO inventory (item_name, category, quantity, unit) VALUES
        ('Portland Cement', 'Consumable', 150, 'bags'),
        ('Impact Drill', 'Tool', 8, 'pcs'),
        ('Safety Helmet', 'Gear', 25, 'pcs');
      `);
      console.log('Sample Data Inserted Successfully!');
    }
    console.log('PostgreSQL Database Initialized Successfully!');
  } catch (err) {
    console.error('Error Initializing Database:', err.message);
  }
}
initDB();

// ---------------- BACKEND API ROUTES ----------------

app.post('/api/login', async (req, res) => {
  const { pin } = req.body;
  try {
    const result = await pool.query('SELECT * FROM users WHERE pin_code = $1', [pin]);
    if (result.rows.length === 0) return res.status(401).json({ error: 'Maling PIN Code!' });
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/attendance/qr-clock', async (req, res) => {
  const { qr_code } = req.body;
  const today = new Date().toISOString().split('T')[0];

  try {
    const userRes = await pool.query('SELECT * FROM users WHERE qr_code = $1', [qr_code]);
    if (userRes.rows.length === 0) return res.status(404).json({ error: 'Hindi kilala ang QR Code!' });

    const worker = userRes.rows[0];
    const check = await pool.query('SELECT * FROM attendance WHERE user_id = $1 AND date = $2', [worker.id, today]);

    if (check.rows.length === 0) {
      await pool.query('INSERT INTO attendance (user_id, date, time_in) VALUES ($1, $2, NOW())', [worker.id, today]);
      res.json({ message: `CLOCK-IN Success: ${worker.full_name}` });
    } else if (!check.rows[0].time_out) {
      await pool.query('UPDATE attendance SET time_out = NOW() WHERE id = $1', [check.rows[0].id]);
      res.json({ message: `CLOCK-OUT Success: ${worker.full_name}` });
    } else {
      res.status(400).json({ error: `${worker.full_name} ay tapos na mag-shift ngayon.` });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/payroll/:user_id', async (req, res) => {
  const { user_id } = req.params;
  try {
    const userRes = await pool.query('SELECT * FROM users WHERE id = $1', [user_id]);
    if (userRes.rows.length === 0) return res.status(404).json({ error: 'Worker Not Found' });
    const worker = userRes.rows[0];

    const attRes = await pool.query('SELECT COUNT(*) as days, COALESCE(SUM(overtime_hours),0) as ot FROM attendance WHERE user_id = $1 AND time_out IS NOT NULL', [user_id]);
    const valeRes = await pool.query("SELECT COALESCE(SUM(amount),0) as vale FROM vale_requests WHERE user_id = $1 AND status = 'Approved'", [user_id]);

    const daysWorked = parseInt(attRes.rows[0].days) || 0;
    const totalOT = parseFloat(attRes.rows[0].ot) || 0;
    const totalVale = parseFloat(valeRes.rows[0].vale) || 0;

    const hourlyRate = worker.daily_rate / 8;
    const basicPay = daysWorked * worker.daily_rate;
    const otPay = totalOT * (hourlyRate * 1.25);
    const netPay = (basicPay + otPay) - totalVale;

    res.json({
      worker: worker.full_name,
      position: worker.position,
      daily_rate: worker.daily_rate,
      days_worked: daysWorked,
      total_ot_hours: totalOT,
      basic_pay: basicPay,
      ot_pay: otPay,
      total_vale: totalVale,
      net_pay: netPay
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/inventory', async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM inventory ORDER BY id ASC');
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------- FRONTEND UI ----------------
app.get('/', (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html lang="tl">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Builders Admin & Worker Portal</title>
      <script src="https://cdn.tailwindcss.com"></script>
      <script src="https://unpkg.com/html5-qrcode"></script>
    </head>
    <body class="bg-slate-900 text-white min-h-screen">
      <nav class="bg-slate-800 border-b border-slate-700 p-4 flex justify-between items-center max-w-5xl mx-auto rounded-b-xl">
        <h1 class="text-xl font-bold text-amber-400">🏗️ BUILDERS APP</h1>
        <div class="space-x-2">
          <button onclick="switchTab('qr')" class="bg-amber-500 text-slate-900 font-bold px-3 py-1.5 rounded-lg text-sm">📷 QR Scanner</button>
          <button onclick="switchTab('portal')" class="bg-slate-700 px-3 py-1.5 rounded-lg text-sm">👤 Worker Portal</button>
          <button onclick="switchTab('inventory')" class="bg-slate-700 px-3 py-1.5 rounded-lg text-sm">📦 Inventory</button>
        </div>
      </nav>
      <main class="max-w-2xl mx-auto mt-6 p-4">
        <div id="tab-qr" class="bg-slate-800 p-6 rounded-2xl shadow-xl text-center">
          <h2 class="text-xl font-bold mb-2 text-amber-400">QR Attendance Station</h2>
          <p class="text-xs text-slate-400 mb-4">I-tapat ang QR Code ng Worker (e.g., WORKER-1111) sa Camera</p>
          <div id="reader" class="overflow-hidden rounded-xl bg-black border-2 border-amber-500 mb-4"></div>
          <div id="qr-result" class="hidden p-3 rounded-xl text-sm font-bold"></div>
        </div>
        <div id="tab-portal" class="hidden bg-slate-800 p-6 rounded-2xl shadow-xl">
          <div id="login-form">
            <h2 class="text-xl font-bold text-center text-amber-400 mb-4">Worker Login</h2>
            <input type="password" id="pin-input" placeholder="Enter PIN (e.g. 1111)" class="w-full bg-slate-700 border border-slate-600 p-3 rounded-lg mb-4 text-center text-xl tracking-widest text-white">
            <button onclick="loginWorker()" class="w-full bg-amber-500 text-slate-900 font-bold py-3 rounded-lg">LOGIN</button>
          </div>
          <div id="worker-dashboard" class="hidden space-y-4">
            <div class="flex justify-between items-center border-b border-slate-700 pb-3">
              <div>
                <h3 class="text-lg font-bold text-amber-400" id="w-name">-</h3>
                <p class="text-xs text-slate-400" id="w-pos">-</p>
              </div>
              <button onclick="location.reload()" class="bg-red-500/20 text-red-400 text-xs px-3 py-1 rounded border border-red-500">Logout</button>
            </div>
            <div class="bg-slate-700/50 p-4 rounded-xl space-y-2 text-sm">
              <h4 class="font-bold text-slate-300 border-b border-slate-600 pb-1">Kalkulasyon ng Sahod</h4>
              <div class="flex justify-between"><span>Daily Rate:</span> <span id="p-rate" class="font-bold">₱0.00</span></div>
              <div class="flex justify-between"><span>Araw na Pumasok:</span> <span id="p-days" class="font-bold">0 days</span></div>
              <div class="flex justify-between"><span>Overtime Pay:</span> <span id="p-ot" class="font-bold">₱0.00</span></div>
              <div class="flex justify-between text-red-400"><span>Bawas (Vale):</span> <span id="p-vale" class="font-bold">-₱0.00</span></div>
              <hr class="border-slate-600">
              <div class="flex justify-between text-base font-bold text-emerald-400"><span>Net Pay:</span> <span id="p-net">₱0.00</span></div>
            </div>
          </div>
        </div>
        <div id="tab-inventory" class="hidden bg-slate-800 p-6 rounded-2xl shadow-xl">
          <h2 class="text-xl font-bold mb-4 text-amber-400">Site Inventory Status</h2>
          <div id="inventory-list" class="space-y-3">Loading inventory...</div>
        </div>
      </main>
      <script>
        let scanner = null, loggedUser = null;
        function switchTab(tabName) {
          document.getElementById('tab-qr').classList.add('hidden');
          document.getElementById('tab-portal').classList.add('hidden');
          document.getElementById('tab-inventory').classList.add('hidden');
          document.getElementById('tab-' + tabName).classList.remove('hidden');
          if(tabName === 'qr') startQR();
          if(tabName === 'inventory') loadInventory();
        }
        function startQR() {
          if (!scanner) {
            scanner = new Html5QrcodeScanner("reader", { fps: 10, qrbox: 250 });
            scanner.render(async (decodedText) => {
              scanner.pause();
              const resBox = document.getElementById('qr-result');
              resBox.classList.remove('hidden', 'bg-emerald-600', 'bg-red-600');
              resBox.innerText = "Processing Scan...";
              try {
                const res = await fetch('/api/attendance/qr-clock', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ qr_code: decodedText })
                });
                const data = await res.json();
                if(res.ok) {
                  resBox.classList.add('bg-emerald-600');
                  resBox.innerText = "✓ " + data.message;
                } else {
                  resBox.classList.add('bg-red-600');
                  resBox.innerText = "X " + data.error;
                }
              } catch(e) {
                resBox.classList.add('bg-red-600');
                resBox.innerText = "Connection error";
              }
              setTimeout(() => { resBox.classList.add('hidden'); scanner.resume(); }, 3000);
            });
          }
        }
        async function loginWorker() {
          const pin = document.getElementById('pin-input').value;
          const res = await fetch('/api/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pin })
          });
          const data = await res.json();
          if (res.ok) {
            loggedUser = data;
            document.getElementById('login-form').classList.add('hidden');
            document.getElementById('worker-dashboard').classList.remove('hidden');
            document.getElementById('w-name').innerText = loggedUser.full_name;
            document.getElementById('w-pos').innerText = loggedUser.position;
            loadPayroll(loggedUser.id);
          } else { alert(data.error); }
        }
        async function loadPayroll(userId) {
          const res = await fetch('/api/payroll/' + userId);
          const data = await res.json();
          if(res.ok) {
            document.getElementById('p-rate').innerText = '₱' + data.daily_rate;
            document.getElementById('p-days').innerText = data.days_worked + ' araw';
            document.getElementById('p-ot').innerText = '₱' + data.ot_pay;
            document.getElementById('p-vale').innerText = '-₱' + data.total_vale;
            document.getElementById('p-net').innerText = '₱' + data.net_pay.toLocaleString();
          }
        }
        async function loadInventory() {
          const res = await fetch('/api/inventory');
          const data = await res.json();
          const list = document.getElementById('inventory-list');
          list.innerHTML = '';
          data.forEach(item => {
            list.innerHTML += \`<div class="flex justify-between items-center bg-slate-700 p-3 rounded-lg"><div><div class="font-bold text-white">\${item.item_name}</div><div class="text-xs text-slate-400">\${item.category}</div></div><div class="font-bold text-amber-400 text-lg">\${item.quantity} \${item.unit}</div></div>\`;
          });
        }
        startQR();
      </script>
    </body>
    </html>
  `);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server listening on port ${PORT}`));