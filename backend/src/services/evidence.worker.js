const Evidence = require('../models/Evidence');
const { triggerAIAnalysis, triggerBlockchainRegistration } = require('./evidence.service');

// One serial consumer per installation. Persist work across restarts.
async function processNext() {
  const item = await Evidence.findOne({ workPending: true, status: { $ne: 'rejected' } })
    .sort({ uploadedAt: 1, _id: 1 });
  if (!item) return false;
  // Do not overwrite a concurrent soft deletion.
  item.$where = { status: { $ne: 'rejected' } };
  const user = item.uploadedBy.toString();
  if (!['manual_review', 'analyzed'].includes(item.analysisStatus)) {
    await triggerAIAnalysis(item, user);
  }
  if (item.registrationStatus !== 'verified') await triggerBlockchainRegistration(item, user);
  item.workPending = false;
  await item.save();
  return true;
}

function startWorker() {
  let stopped = false;
  let timer;
  async function poll() {
    let delay = 1000;
    try {
      if (await processNext()) delay = 0;
    } catch (err) {
      console.error('Evidence processing interrupted:', err.message);
      delay = 5000;
    }
    if (!stopped) timer = setTimeout(poll, delay);
  }
  poll();
  return () => { stopped = true; clearTimeout(timer); };
}

module.exports = { startWorker, processNext };
