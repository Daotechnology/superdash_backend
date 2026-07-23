'use strict';

require('dotenv').config();

const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const EMAIL = process.env.SEED_EMAIL || 'admin@superdash.com';
const PASSWORD = process.env.SEED_PASSWORD || 'Admin1234!';

const userSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, default: null },
    name: { type: String, trim: true },
    role: { type: String, enum: ['user', 'admin'], default: 'user' },
    status: { type: String, enum: ['pending', 'active'], default: 'pending' },
  },
  { timestamps: true },
);

const User = mongoose.model('User', userSchema);

(async () => {
  await mongoose.connect(process.env.DATABASE_URL);

  const existing = await User.findOne({ email: EMAIL });
  if (existing) {
    await User.deleteOne({ email: EMAIL });
    console.log('Removed existing user, re-creating...');
  }

  const passwordHash = await bcrypt.hash(PASSWORD, 12);
  await User.create({ email: EMAIL, passwordHash, name: 'Admin', role: 'admin', status: 'active' });

  console.log('\n Admin user created:');
  console.log(`  Email:    ${EMAIL}`);
  console.log(`  Password: ${PASSWORD}`);
  console.log('\n Run: node scripts/seed-admin.js to reset at any time.\n');

  await mongoose.disconnect();
})();
