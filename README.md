# רדאר המשרות

אפליקציית חיפוש עבודה למשתחררים ולבעלי ניסיון בישראל, בכל תחום.

## מבנה
- `public/` – האפליקציה (עמוד אחד, עברית, מותאם לטלפון, אפשר להתקין למסך הבית).
- `public/radar-bridge.js` – מחבר את האפליקציה לשרת: בינה מלאכותית, מאגר נתונים, קול והורדות.
- `netlify/functions/ai.mts` – Claude עם חיפוש ברשת, דרך Netlify AI Gateway (בלי מפתח API נפרד).
- `netlify/functions/db.mts` – מאגר נתונים על Netlify Blobs: משרות של מגייסים, מדד מענה, שכר בעילום שם, ומעקב אישי לכל משתמש.

## העלאה ל-Netlify
1. ב-Netlify: Add new project → Import an existing project → בוחרים את הריפו הזה.
2. אין פקודת build. תיקיית הפרסום: `public` (מוגדר ב-`netlify.toml`).
3. אחרי ההעלאה הראשונה ל-production, ה-AI Gateway מופעל לבד.
4. אופציונלי: משתנה סביבה `ADMIN_KEY` כדי לקרוא את נתוני השכר (`/api/db?coll=insights` עם כותרת `x-admin-key`).

עלויות ה-AI יורדות מהקרדיטים של צוות ה-Netlify. מומלץ להגדיר התראת שימוש.
