const assert = require('node:assert/strict');
const {randomBytes} = require('node:crypto');
const {ethers} = require('../../backend/node_modules/ethers');
const mongoose = require('../../backend/node_modules/mongoose');
const fresh = () => randomBytes(32).toString('hex');
const {chromium} = require('../../frontend/node_modules/playwright');
const express = require('../../backend/node_modules/express');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const origin = 'http://127.0.0.1:14200';
const tempDirectory = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'ev-test-'));
let browser;
const db = 'ev_smoke_'+fresh().slice(0,16);
const chain = 'http://127.0.0.1:18545';
Object.assign(process.env, {PORT:'13002', STORAGE_PATH:tempDirectory, CORS_ORIGIN:origin, EMAIL_TRANSPORT:'file', EMAIL_OUTBOX_DIR:tempDirectory, MFA_REQUIRED_ROLES:'admin', ENCRYPTION_KEY:fresh(),
  JWT_SECRET:fresh(), JWT_MFA_CHALLENGE_SECRET:fresh(), JWT_REFRESH_SECRET:fresh(),
  AI_SERVICE_URL:'http://127.0.0.1:18002', BLOCKCHAIN_NETWORK_URL:chain,
  MONGODB_URI:'mongodb://127.0.0.1:27017/'+db});
async function main(){
  const provider = new ethers.JsonRpcProvider(chain);
  const signer = await provider.getSigner(0);
  const temp = ethers.Wallet.createRandom();
  const artifact = require('../../blockchain/artifacts/contracts/EvidenceRegistry.sol/EvidenceRegistry.json');
  const contract = await new ethers.ContractFactory(artifact.abi, artifact.bytecode, signer).deploy();
  await contract.waitForDeployment();
  await (await signer.sendTransaction({to:temp.address,value:ethers.parseEther('1')})).wait();
  await (await contract.addAuthorizedRegistrar(temp.address)).wait();
  process.env.BLOCKCHAIN_PRIVATE_KEY = temp.privateKey;
  process.env.EVIDENCE_REGISTRY_ADDRESS = await contract.getAddress();
  const server = await require('../../backend/src/server');
  const site = express();
  const assets = path.resolve('frontend/dist/frontend/browser');
  site.use('/api', (req, res) => {
    const upstream = http.request({host:'127.0.0.1',port:13002,method:req.method,
      path:req.originalUrl,headers:req.headers}, response => {
      res.writeHead(response.statusCode,response.headers);
      response.pipe(res);
    });
    upstream.on('error', () => res.sendStatus(502));
    req.pipe(upstream);
  });
  site.use(express.static(assets));
  site.get('*', (_, res) => res.sendFile(path.join(assets,'index.html')));
  await new Promise(resolve => site.listen(14200,'127.0.0.1',resolve));
  browser = await chromium.launch({channel:process.env.E2E_CHANNEL || undefined,headless:true});
  const page = await browser.newPage({viewport:{width:1440,height:960}});
  page.setDefaultTimeout(20000);
  page.on('pageerror', e=>console.error(e.message.slice(0,200)));
  page.on('response', r=>{if(r.url().includes('/api/') && r.status()>=400)console.log(r.status(),new URL(r.url()).pathname)});
  const visit = route => page.goto(origin+route,{waitUntil:'domcontentloaded'});
  const fill = (field,value)=>page.locator('[formcontrolname="'+field+'"]').fill(value);
  const submit = ()=>page.locator('button[type=submit]').click();
  const email = db+'@example.test';
  const password = fresh()+'Aa!9';
  try {
    await visit('/auth/register');
    for (const [field,value] of Object.entries({firstName:'Sample',lastName:'Investigator',email,password,confirmPassword:password})) await fill(field,value);
    await submit();
    await page.waitForURL('**/auth/login*');
    console.log('Registration passed');
    await fill('email',email);
    await fill('password',password);
    await submit();
    await page.waitForURL('**/dashboard*');
    console.log('Login passed');
    await visit('/investigations');
    await page.locator('.new-case-btn').click();
    await fill('title','Synthetic case');
    await fill('description','Browser verification on a disposable database');
    await page.locator('button[form=investigationForm]').click();
    await page.locator('tr.case-row').filter({hasText:'Synthetic case'}).first().waitFor();
    console.log('Investigation passed');
    const options = page.waitForResponse(r => r.url().includes('/api/investigations') && r.request().method() === 'GET');
    await visit('/evidence/upload');
    assert.ok((await (await options).json()).investigations.some(item => item.title === 'Synthetic case'));
    await page.waitForLoadState('networkidle');
    await page.locator('mat-select').first().click();
    await page.getByRole('option',{name:/Synthetic case/}).first().click();
    const buffer = Buffer.from('synthetic text fixture');
    await page.locator('input[type=file]').setInputFiles({name:'demo.txt',mimeType:'text/plain',buffer});
    await page.locator('.upload-submit-btn').click();
    await page.waitForURL(/\/evidence\/[a-f0-9]{24}/);
    const id=new URL(page.url()).pathname.split('/').pop();
    await page.locator('.status-chip').filter({hasText:/Registration Verified/i}).first().waitFor({timeout:90000});
    const result = await require('../../backend/src/models/AIAnalysis').findOne({evidenceId:id});
    assert.equal(result.extractedText,buffer.toString());
    assert.equal((await contract.getProof(id)).sha256Hash,ethers.sha256(buffer));
    console.log('Stored, analyzed and registered');
    await visit('/reports/'+id);
    const download=page.waitForEvent('download');
    await page.getByRole('button',{name:/Export PDF/i}).click();
    const file=await download;
    assert.equal(fs.readFileSync(await file.path()).subarray(0,5).toString(),'%PDF-');
    console.log('Browser PDF download passed');
  } catch (error) {
    console.error(new URL(page.url()).pathname,(await page.locator('body').innerText()).slice(-480));
    throw error;
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1}).finally(async()=>{
  if(browser) await browser.close();
  if(mongoose.connection.name===db) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  fs.rmSync(tempDirectory,{recursive:true,force:true});
  process.exit(process.exitCode || 0);
});
