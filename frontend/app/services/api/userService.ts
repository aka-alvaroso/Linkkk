import { API_CONFIG, defaultFetchOptions } from "@/app/config/api";
import { HttpError } from "@/app/utils/errors";
import type { ApiResponse } from "@/app/types";
import type { User } from "@/app/stores/authStore";
import { csrfService } from "./csrfService";

interface UpdateUserDTO {
  email?: string;
  username?: string;
  password?: string;
  /** Required by the server to change the email or the password of an account that has one */
  currentPassword?: string;
}

class UserService {
  private baseUrl = `${API_CONFIG.BASE_URL}/user`;

  /**
   * Handle API response and extract data or throw appropriate error
   */
  private async handleResponse<T>(response: Response): Promise<T> {
    let data: ApiResponse<T>;

    try {
      data = await response.json();
    } catch (error) {
      throw new HttpError(
        response.status,
        "INVALID_RESPONSE",
        "Invalid response from server",
        false
      );
    }

    if (!response.ok) {
      throw new HttpError(
        response.status,
        data.code || "UNKNOWN_ERROR",
        data.message || response.statusText,
        response.status >= 500,
        Array.isArray(data.details)
          ? (data.details as Array<{ field: string; message: string }>)
          : undefined
      );
    }

    if (!data.success || !data.data) {
      throw new HttpError(
        response.status,
        "INVALID_RESPONSE",
        "Invalid response structure",
        false
      );
    }

    return data.data;
  }

  /**
   * Update user profile
   */
  async updateUser(updates: UpdateUserDTO): Promise<User> {
    await csrfService.ensureToken();
    const csrfToken = await csrfService.getToken();
    const headers = {
      ...defaultFetchOptions.headers,
      "X-CSRF-Token": csrfToken,
    };

    const response = await fetch(`${this.baseUrl}`, {
      ...defaultFetchOptions,
      method: "PUT",
      body: JSON.stringify(updates),
      headers,
    });

    return this.handleResponse<User>(response);
  }

  /**
   * Delete user data
   */
  async deleteUserData(): Promise<object> {
    await csrfService.ensureToken();
    const csrfToken = await csrfService.getToken();
    const headers = {
      ...defaultFetchOptions.headers,
      "X-CSRF-Token": csrfToken,
    };

    const response = await fetch(`${this.baseUrl}/data`, {
      ...defaultFetchOptions,
      method: "DELETE",
      headers,
    });

    return this.handleResponse<object>(response);
  }

  /**
   * Delete user account
   */
  async deleteUserAccount(currentPassword?: string): Promise<void> {
    await csrfService.ensureToken();
    const csrfToken = await csrfService.getToken();
    const headers = {
      ...defaultFetchOptions.headers,
      "X-CSRF-Token": csrfToken,
    };

    const response = await fetch(`${this.baseUrl}`, {
      ...defaultFetchOptions,
      method: "DELETE",
      body: JSON.stringify(currentPassword ? { currentPassword } : {}),
      headers,
    });

    return this.handleResponse<void>(response);
  }

}

export const userService = new UserService();
