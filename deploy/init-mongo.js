const password = process.env.MONGO_APP_PASSWORD;
if (!password) throw new Error('MONGO_APP_PASSWORD is required.');
db.getSiblingDB('inframind').createUser({
  user: 'inframind_app',
  pwd: password,
  roles: [{ role: 'readWrite', db: 'inframind' }],
});
