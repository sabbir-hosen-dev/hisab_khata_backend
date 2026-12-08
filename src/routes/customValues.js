import { Router } from 'express';
import { getDb } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { cleanString, toObjectId } from '../middleware/validate.js';

const router = Router();
router.use(requireAuth);

router.get('/', async (req, res, next) => {
  try {
    const db = getDb();
    const query = { userId: req.user.uid };
    if (req.query.section) query.section = String(req.query.section);
    if (req.query.fieldKey) query.fieldKey = String(req.query.fieldKey);

    const items = await db.collection('customValues').find(query).sort({ createdAt: 1 }).toArray();
    res.json({ ok: true, items });
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const section = cleanString(req.body.section || 'general', 60);
    const fieldKey = cleanString(req.body.fieldKey || 'category', 60);
    const customName = cleanString(req.body.customName, 80);

    if (!customName) {
      return res.status(400).json({ ok: false, message: 'নিজের নাম লিখুন (খালি রাখা যাবে না)।' });
    }

    const normalizedName = customName.toLowerCase();
    const existing = await db.collection('customValues').findOne({
      userId: uid,
      section,
      fieldKey,
      normalizedName,
    });

    if (existing) {
      return res.status(409).json({
        ok: false,
        message: 'এই নামটি ইতিমধ্যেই সংরক্ষিত আছে।',
        item: existing,
      });
    }

    const now = new Date();
    const doc = {
      userId: uid,
      section,
      fieldKey,
      customName,
      normalizedName,
      createdAt: now,
      updatedAt: now,
    };

    const result = await db.collection('customValues').insertOne(doc);
    res.status(201).json({ ok: true, item: { _id: result.insertedId, ...doc } });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const _id = toObjectId(req.params.id, 'কাস্টম ভ্যালু ID');
    const customName = cleanString(req.body.customName, 80);

    if (!customName) {
      return res.status(400).json({ ok: false, message: 'নাম খালি রাখা যাবে না।' });
    }

    await db.collection('customValues').updateOne(
      { _id, userId: uid },
      {
        $set: {
          customName,
          normalizedName: customName.toLowerCase(),
          updatedAt: new Date(),
        },
      }
    );
    const updated = await db.collection('customValues').findOne({ _id });
    res.json({ ok: true, item: updated });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const db = getDb();
    const _id = toObjectId(req.params.id, 'কাস্টম ভ্যালু ID');
    await db.collection('customValues').deleteOne({ _id, userId: req.user.uid });
    res.json({ ok: true, message: 'কাস্টম অপশন মুছে ফেলা হয়েছে।' });
  } catch (err) {
    next(err);
  }
});

export default router;
