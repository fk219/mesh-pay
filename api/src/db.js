import mongoose from 'mongoose';

export async function connectDb(uri) {
  mongoose.set('strictQuery', true);
  await mongoose.connect(uri);
  return mongoose.connection;
}

export async function assertTransactionSupport() {
  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  const supported = Boolean(hello.setName) || hello.msg === 'isdbgrid';
  if (!supported) {
    throw new Error(
      'MongoDB transactions require a replica set. Use Atlas or a local replica set; standalone MongoDB is not enough for settlement.'
    );
  }
  return hello.setName || hello.msg;
}

export async function disconnectDb() {
  await mongoose.disconnect();
}

export { mongoose };
