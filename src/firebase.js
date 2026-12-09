import { initializeApp } from "firebase/app";
import { getDatabase } from "firebase/database";


const firebaseConfig = {
  apiKey: "AIzaSyCmXeSVWI68k-ZEa82q5heVg8yDmiXfEb4",
  authDomain: "iplauction-ed2a0.firebaseapp.com",
  databaseURL: "https://iplauction-ed2a0-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "iplauction-ed2a0",
  storageBucket: "iplauction-ed2a0.firebasestorage.app",
  messagingSenderId: "870435447368",
  appId: "1:870435447368:web:193dc419365dec6c822e7d",
  measurementId: "G-YRKC1D9TYY"
};

const app = initializeApp(firebaseConfig);
export const db = getDatabase(app);