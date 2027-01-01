const prisma = require("../prisma/client");
const { updateUserSchema } = require("../validators/user");
const jwt = require("jsonwebtoken");
const config = require("../config/environment");
const { hashPassword, passwordChangeCutoff } = require("../utils/password");
const { checkOwner, forgetConfirmation } = require("../utils/accountOwner");
const { noticeEmailChanged, noticePasswordChanged } = require("../utils/accountNotices");
const stripeService = require("../services/stripe");

const { successResponse, errorResponse } = require("../utils/response");
const ERRORS = require("../constants/errorCodes");

const updateUser = async (req, res) => {
  const user = req.user;
  const { email, username, password } = req.body;

  const validate = updateUserSchema.safeParse(req.body);

  if (!validate.success) {
    const issues = validate.error.issues.map((issue) => {
      return {
        field: issue.path[0],
        message: issue.message,
      };
    });

    return errorResponse(res, ERRORS.INVALID_DATA, issues);
  }

  try {
    let sessionCutoff = null;
    let owner = { where: { id: user.id } };

    // SECURITY: Explicitly build update object with only allowed fields (prevents Mass Assignment)
    const updateData = {};

    // The web may send the email as it was: that changes nothing
    const newEmail = validate.data.email !== user.email ? validate.data.email : undefined;
    if (newEmail !== undefined) updateData.email = newEmail;
    if (username !== undefined) updateData.username = validate.data.username;

    // SECURITY: an open session is not enough to change what signs in to the account
    if (newEmail !== undefined || password !== undefined) {
      owner = await checkOwner(req, [
        ...(newEmail !== undefined ? ["email"] : []),
        ...(password !== undefined ? ["password"] : []),
      ]);
      if (owner.error) return errorResponse(res, owner.error);

      if (password !== undefined) {
        updateData.password = await hashPassword(validate.data.password);
      }
      // Signs out every other session (see middlewares/auth.js)
      sessionCutoff = passwordChangeCutoff();
      updateData.passwordChangedAt = sessionCutoff.date;
    }

    const update = {
      where: owner.where,
      data: updateData,
      select: {
        id: true,
        username: true,
        email: true,
        createdAt: true,
        // Don't return password or apiKey
      },
    };
    // The recovery links were sent to the address that is leaving
    const [updatedUser] = await prisma.$transaction([
      prisma.user.update(update),
      ...(newEmail !== undefined
        ? [prisma.passwordResetToken.deleteMany({ where: { userId: user.id } })]
        : []),
    ]);

    if (sessionCutoff) {
      forgetConfirmation(res);
      if (newEmail !== undefined) noticeEmailChanged(user.id, owner.email, newEmail);
      if (password !== undefined) noticePasswordChanged(user.id, owner.email);

      // Keep this browser signed in: its old token is no longer accepted.
      // `iat` is set to the cut-off itself so the new token is not older than it.
      const token = jwt.sign({ id: user.id, iat: sessionCutoff.seconds }, config.security.jwt.authSecret, {
        expiresIn: config.security.jwt.authExpiresIn,
        algorithm: "HS256",
        issuer: "linkkk-api",
        audience: "linkkk-users",
      });

      res.cookie("token", token, {
        maxAge: config.security.cookies.authMaxAge,
        httpOnly: config.security.cookies.httpOnly,
        secure: config.security.cookies.secure,
        sameSite: config.security.cookies.sameSite,
      });
    }

    return successResponse(res, updatedUser);
  } catch (error) {
    if (error.code === "P2002") {
      if (error.meta.target.includes("username"))
        return errorResponse(res, ERRORS.USER_EXISTS);
      if (error.meta.target.includes("email"))
        return errorResponse(res, ERRORS.EMAIL_EXISTS);
    }
    // Somebody changed the account meanwhile, which closed this session
    if (error.code === "P2025") return errorResponse(res, ERRORS.UNAUTHORIZED);
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

const deleteUserData = async (req, res) => {
  const user = req.user;

  try {
    // Delete all links associated with the user
    await prisma.link.deleteMany({
      where: {
        userId: user.id,
      },
    });

    return res.status(200).json({
      success: true,
      data: {},
      message: "All user data deleted successfully",
    });
  } catch (error) {
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

const deleteUser = async (req, res) => {
  const user = req.user;

  try {
    const owner = await checkOwner(req, ["delete"]);
    if (owner.error) return errorResponse(res, owner.error);

    // Stop billing before the account (and its subscription row) disappears.
    // If Stripe fails we abort: deleting the user now would leave an active
    // subscription that keeps charging with nobody able to cancel it.
    const subscription = await prisma.subscription.findUnique({
      where: { userId: user.id },
      select: { stripeSubscriptionId: true },
    });

    if (subscription?.stripeSubscriptionId) {
      await stripeService.cancelSubscriptionImmediately(
        subscription.stripeSubscriptionId
      );
    }

    // Together: the links stay if the account can't be deleted
    await prisma.$transaction([
      prisma.link.deleteMany({ where: { userId: user.id } }),
      prisma.user.delete({ where: owner.where }),
    ]);

    // Clear the authentication cookie
    res.clearCookie("token");
    forgetConfirmation(res);

    return res.status(200).json({
      success: true,
      data: {},
      message: "User account deleted successfully",
    });
  } catch (error) {
    if (error.code === "P2025") return errorResponse(res, ERRORS.UNAUTHORIZED);
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

module.exports = {
  updateUser,
  deleteUserData,
  deleteUser,
};
