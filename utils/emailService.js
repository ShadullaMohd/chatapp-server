import axios from "axios";
import dotenv from "dotenv";

dotenv.config();

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const sendOtpEmail = async (toEmail, username, otp) => {
  if (!process.env.BREVO_API_KEY) {
    throw new Error("BREVO_API_KEY is not configured");
  }

  const safeUsername = escapeHtml(username);
  const safeOtp = escapeHtml(otp);

  try {
    await axios.post(
      "https://api.brevo.com/v3/smtp/email",
      {
        sender: { name: "Let's Connect", email: "chatxapp4@gmail.com" },
        to: [{ email: toEmail }],
        subject: "Your OTP Code - Let's Connect Verification",
        htmlContent: `
          <div style="font-family:Arial,sans-serif;padding:10px">
            <h2>Hi ${safeUsername}, 👋</h2>
            <p>Thank you for registering with Let's Connect!</p>
            <p>Your OTP for verification is:</p>
            <h2 style="color:#2E86C1;">${safeOtp}</h2>
            <p>This code will expire in 15 minutes.</p>
            <br/>
            <p>Cheers,<br/>Let's Connect Team</p>
          </div>
        `,
      },
      {
        headers: {
          "api-key": process.env.BREVO_API_KEY,
          "Content-Type": "application/json",
        },
        timeout: 10000,
      }
    );

    console.log(`✅ OTP email sent to ${toEmail}`);
  } catch (error) {
    console.error(
      "❌ Failed to send OTP email:",
      error.response?.data || error.message
    );
    throw new Error("Failed to send OTP email");
  }
};
