import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { randomInt } from 'crypto';
import { sendResetCodeEmail } from '../utils/emailSender.js';
import { isPasswordResetEmailAvailable } from '../utils/emailConfigService.js';
import {
  findUserByCredentials,
  findUserByEmail,
  fetchAllUsers,
  createUser,
  updateUser,
  deleteUser,
  changeUserState,
  createPasswordResetToken,
  findActiveCostUserById,
  invalidatePasswordResetToken,
  recordAdminPasswordResetRequest,
  verifyPasswordResetCode,
  completePasswordReset,
} from '../models/authModel.js';
import { crearSesion, verificarSesion, cerrarSesion, obtenerSesionesActivas } from '../models/sesionesModel.js';
import { JWT_CONFIG } from '../config/jwt.js';

const generateResetCode = () => String(randomInt(100000, 1000000));
const isValidEmail = (email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
const isDuplicateUserEmail = (error) =>
  error?.code === '23505' && error?.constraint === 'uq_usuario_correo';

export async function getPasswordResetAvailability(req, res) {
  try {
    const available = await isPasswordResetEmailAvailable();
    return res.json(available);
  } catch {
    console.error('[Correo] No se pudo consultar la disponibilidad de recuperación.');
    return res.json(false);
  }
}

// Generar Access Token (15 minutos)
function generarAccessToken(usuario) {
  return jwt.sign(
    {
      id: usuario.id,
      email: usuario.email,
      role: Number(usuario.rol) === 1 ? 'admin' : 'worker',
    },
    JWT_CONFIG.ACCESS_TOKEN_SECRET,
    { expiresIn: JWT_CONFIG.ACCESS_TOKEN_EXPIRES }
  );
}

// Generar Refresh Token (7 días)
function generarRefreshToken(usuario) {
  return jwt.sign(
    {
      id: usuario.id,
      email: usuario.email,
    },
    JWT_CONFIG.REFRESH_TOKEN_SECRET,
    { expiresIn: JWT_CONFIG.REFRESH_TOKEN_EXPIRES }
  );
}

// Login del usuario
export async function login(req, res) {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Email y contraseña son requeridos',
      });
    }

    const usuario = await findUserByCredentials(email, password, req.ip || null);

    if (!usuario) {
      return res.status(401).json({
        success: false,
        message: 'Credenciales no válidas',
      });
    }

    const role = Number(usuario.rol) === 1 ? 'admin' : 'worker';

    // Generar tokens
    const accessToken = generarAccessToken(usuario);
    const refreshToken = generarRefreshToken(usuario);

    // Obtener información del dispositivo (User-Agent)
    const userAgent = req.get('user-agent') || 'Desconocido';
    const ipAddress = req.ip || req.connection.remoteAddress || 'Desconocida';

    // Guardar sesión en la BD
    const sesion = await crearSesion(usuario.id, refreshToken, userAgent, ipAddress);

    // Enviar refresh token en HttpOnly Cookie
    res.cookie('refreshToken', refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production', // False en desarrollo (localhost), true en producción
      sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000, // 7 días
      path: '/',
    });

    res.json({
      success: true,
      message: 'Login exitoso',
      data: {
        id: usuario.id,
        email: usuario.email,
        nombre: usuario.nombre,
        apellidos: usuario.apellidos || '',
        role,
        accessToken, // Retornar access token en el body
      },
    });
  } catch (error) {
    console.error('Error en login:', error);
    res.status(500).json({
      success: false,
      message: 'Error en el servidor',
    });
  }
}

export async function requestPasswordReset(req, res) {
  let resetTokenId = null
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : ''

    if (!isValidEmail(email)) {
      return res.status(400).json({
        success: false,
        message: 'Ingresa un correo electrónico válido.',
      })
    }

    const usuario = await findUserByEmail(email)
    if (!usuario) {
      return res.json({
        success: true,
        message: 'Si el correo está registrado, recibirás un código de recuperación.',
      })
    }

    const code = generateResetCode()
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000)

    const resetToken = await createPasswordResetToken(usuario.id, code, expiresAt)
    resetTokenId = resetToken.id
    const emailSent = await sendResetCodeEmail(usuario.correoRecuperacion || usuario.email, code)
    if (!emailSent) {
      await invalidatePasswordResetToken(resetTokenId)
      return res.status(503).json({
        success: false,
        message: 'No se pudo enviar el código de recuperación. Revisa la configuración del correo e inténtalo de nuevo.',
      })
    }

    return res.json({
      success: true,
      message: 'Si el correo está registrado, recibirás un código de recuperación.',
    })
  } catch (error) {
    if (resetTokenId) {
      try {
        await invalidatePasswordResetToken(resetTokenId)
      } catch (cleanupError) {
        console.error('Error invalidando código de recuperación no enviado:', cleanupError)
      }
    }
    console.error('Error en requestPasswordReset:', error.stack || error)
    res.status(500).json({
      success: false,
      message:
        error?.message ||
        'Error en el servidor al enviar el código. Revisa la configuración SMTP.',
    })
  }
}

export async function requestUserPasswordReset(req, res) {
  let resetTokenId = null;
  try {
    const userId = Number(req.params.id);
    const motivo = typeof req.body?.motivo === 'string' ? req.body.motivo.trim() : '';
    if (!Number.isSafeInteger(userId) || userId <= 0) {
      return res.status(400).json({ success: false, message: 'Identificador de usuario inválido.' });
    }
    if (motivo.length > 300) {
      return res.status(400).json({ success: false, message: 'El motivo no puede superar 300 caracteres.' });
    }

    const usuario = await findActiveCostUserById(userId);
    if (!usuario) {
      return res.status(404).json({ success: false, message: 'No se encontró un usuario activo del módulo de Costos.' });
    }

    const code = generateResetCode();
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
    const resetToken = await createPasswordResetToken(usuario.id, code, expiresAt);
    resetTokenId = resetToken.id;

    await recordAdminPasswordResetRequest({
      userId: usuario.id,
      userName: usuario.nombre,
      reason: motivo || 'El administrador solicitó el envío de un código de recuperación.',
    });
    const emailSent = await sendResetCodeEmail(usuario.correoRecuperacion || usuario.email, code);
    if (!emailSent) {
      throw new Error('No se pudo enviar el código de recuperación.');
    }

    return res.json({
      success: true,
      message: 'Se envió un código al correo de recuperación del usuario. Para validarlo, ingrese en “Olvidé mi contraseña” el correo con el que inicia sesión.',
    });
  } catch (error) {
    if (resetTokenId) {
      try {
        await invalidatePasswordResetToken(resetTokenId);
      } catch (cleanupError) {
        console.error('Error invalidando código de recuperación no enviado:', cleanupError);
      }
    }
    console.error('Error en requestUserPasswordReset:', error.stack || error);
    return res.status(500).json({
      success: false,
      message: 'No se pudo enviar el código de recuperación. Inténtalo nuevamente o revisa la configuración del correo.',
    });
  }
}

export async function verifyResetCode(req, res) {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : ''
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : ''

    if (!email || !code) {
      return res.status(400).json({
        success: false,
        message: 'El correo y el código son requeridos.',
      })
    }

    const verification = await verifyPasswordResetCode(email, code)
    if (!verification) {
      return res.status(400).json({
        success: false,
        message: 'Código inválido, expirado o con demasiados intentos. Solicita uno nuevo.',
      })
    }

    res.json({
      success: true,
      data: { loginEmail: verification.loginEmail },
      message: 'Código válido. Elige una contraseña nueva.',
    })
  } catch (error) {
    console.error('Error en verifyResetCode:', error)
    res.status(500).json({
      success: false,
      message: 'Error en el servidor al verificar el código.',
    })
  }
}

export async function recoverPassword(req, res) {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : ''
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : ''
    const password = typeof req.body?.password === 'string' ? req.body.password : ''

    if (!email || !code || !password) {
      return res.status(400).json({
        success: false,
        message: 'El correo, el código y la nueva contraseña son requeridos.',
      })
    }

    if (password.length < 8) {
      return res.status(400).json({
        success: false,
        message: 'La contraseña debe tener al menos 8 caracteres.',
      })
    }

    const passwordHash = await bcrypt.hash(password, 12)
    const updated = await completePasswordReset(email, code, passwordHash)
    if (!updated) {
      return res.status(400).json({
        success: false,
        message: 'Código inválido, expirado o con demasiados intentos. Solicita uno nuevo.',
      })
    }

    res.json({
      success: true,
      message: 'Contraseña actualizada correctamente. Ya puedes iniciar sesión.',
    })
  } catch (error) {
    console.error('Error en recoverPassword:', error)
    res.status(500).json({
      success: false,
      message: 'Error en el servidor',
    })
  }
}

export async function createUserController(req, res) {
  try {
    const {
      nombre,
      apellidos,
      correo,
      correoRecuperacion,
      contraseña,
      rol,
      fincas = [],
      cultivos = [],
      modulos,
    } = req.body

    if (!nombre || !apellidos || !correo || !rol || typeof contraseña !== 'string' || contraseña.length < 8) {
      return res.status(400).json({
        success: false,
        message: 'Todos los campos son requeridos y la contraseña inicial debe tener al menos 8 caracteres.',
      })
    }

    const modulosSeleccionados = modulos === undefined ? ['costos'] : modulos
    const modulosPermitidos = new Set(['costos', 'inventario'])
    if (
      !Array.isArray(modulosSeleccionados) ||
      modulosSeleccionados.length === 0 ||
      modulosSeleccionados.some((modulo) => !modulosPermitidos.has(modulo))
    ) {
      return res.status(400).json({
        success: false,
        message: 'Selecciona al menos un módulo válido: Costos o Inventario.',
      })
    }
    const modulosUnicos = [...new Set(modulosSeleccionados)]

    const cleanNombre = nombre
      .trim()
      .split(' ')
      .filter(Boolean)
      .map((word) => word[0].toUpperCase() + word.slice(1).toLowerCase())
      .join(' ')

    const cleanApellidos = apellidos
      .trim()
      .split(' ')
      .filter(Boolean)
      .map((word) => word[0].toUpperCase() + word.slice(1).toLowerCase())
      .join(' ')

    const cleanCorreo = correo.trim().toLowerCase()
    const cleanCorreoRecuperacion = typeof correoRecuperacion === 'string' && correoRecuperacion.trim()
      ? correoRecuperacion.trim().toLowerCase()
      : cleanCorreo

    if (!isValidEmail(cleanCorreoRecuperacion)) {
      return res.status(400).json({
        success: false,
        message: 'Ingresa un correo de recuperación válido.',
      })
    }

    const nuevoUsuario = await createUser({
      nombre: cleanNombre,
      apellidos: cleanApellidos,
      correo: cleanCorreo,
      correoRecuperacion: cleanCorreoRecuperacion,
      contraseña: await bcrypt.hash(contraseña, 12),
      rol,
      fincas,
      cultivos,
      modulos: modulosUnicos,
    })

    const userResponse = {
      id: nuevoUsuario.id,
      nombre: nuevoUsuario.primer_nombre,
      apellidos: nuevoUsuario.primer_apellido,
      email: nuevoUsuario.email,
      correoRecuperacion: nuevoUsuario.correoRecuperacion,
      rol: Number(nuevoUsuario.rol) === 1 ? 'Administrador' : 'Trabajador',
      fincas,
      cultivos,
      modulos: nuevoUsuario.modulos,
    }

    res.status(201).json({
      success: true,
      message: 'Usuario creado con la contraseña inicial configurada. Comparte la contraseña por un medio seguro; el usuario podrá cambiarla desde “Olvidé mi contraseña”.',
      data: userResponse,
    })
  } catch (error) {
    console.error('Error en createUserController:', error)
    if (error?.code === 'MODULE_CATALOG_INCOMPLETE') {
      return res.status(503).json({
        success: false,
        message: 'No está configurado el catálogo de módulos. Aplica la migración 007-seed-user-access-modules.up.sql y vuelve a intentar.',
      })
    }
    if (isDuplicateUserEmail(error)) {
      return res.status(409).json({
        success: false,
        message: 'Ya existe un usuario registrado con ese correo. Usa un correo diferente.',
      })
    }
    res.status(500).json({
      success: false,
      message: 'Error al crear el usuario',
    })
  }
}

export async function updateUserController(req, res) {
  try {
    const { id } = req.params
    const { nombre, apellidos, correo, correoRecuperacion, rol, fincas = [], cultivos = [], modulos } = req.body
    const nuevaContraseña = req.body['nuevaContraseña']

    if (!nombre || !apellidos || !correo || !rol) {
      return res.status(400).json({
        success: false,
        message: 'Todos los campos son requeridos',
      })
    }

    // Contraseña nueva opcional: vacía o ausente = no se cambia.
    const cambiaContraseña = nuevaContraseña !== undefined && nuevaContraseña !== null && nuevaContraseña !== ''
    if (cambiaContraseña && (typeof nuevaContraseña !== 'string' || nuevaContraseña.length < 8)) {
      return res.status(400).json({
        success: false,
        message: 'La nueva contraseña debe tener al menos 8 caracteres.',
      })
    }

    const modulosPermitidos = new Set(['costos', 'inventario'])
    if (
      modulos !== undefined &&
      (!Array.isArray(modulos) ||
        modulos.length === 0 ||
        modulos.some((modulo) => !modulosPermitidos.has(modulo)))
    ) {
      return res.status(400).json({
        success: false,
        message: 'Selecciona al menos un módulo válido: Costos o Inventario.',
      })
    }

    const cleanNombre = nombre
      .trim()
      .split(' ')
      .filter(Boolean)
      .map((word) => word[0].toUpperCase() + word.slice(1).toLowerCase())
      .join(' ')

    const cleanApellidos = apellidos
      .trim()
      .split(' ')
      .filter(Boolean)
      .map((word) => word[0].toUpperCase() + word.slice(1).toLowerCase())
      .join(' ')

    const cleanCorreo = correo.trim().toLowerCase()
    const hasRecoveryEmail = Object.hasOwn(req.body, 'correoRecuperacion')
    const cleanCorreoRecuperacion = hasRecoveryEmail && typeof correoRecuperacion === 'string'
      ? correoRecuperacion.trim().toLowerCase()
      : undefined

    if (hasRecoveryEmail && !isValidEmail(cleanCorreoRecuperacion || '')) {
      return res.status(400).json({
        success: false,
        message: 'Ingresa un correo de recuperación válido.',
      })
    }

    const updatedUser = await updateUser(id, {
      nombre: cleanNombre,
      apellidos: cleanApellidos,
      correo: cleanCorreo,
      ...(hasRecoveryEmail ? { correoRecuperacion: cleanCorreoRecuperacion } : {}),
      rol,
      fincas,
      cultivos,
      ...(modulos === undefined ? {} : { modulos: [...new Set(modulos)] }),
      ...(cambiaContraseña ? { passwordHash: await bcrypt.hash(nuevaContraseña, 12) } : {}),
    })

    if (!updatedUser) {
      return res.status(404).json({
        success: false,
        message: 'Usuario no encontrado',
      })
    }

    const userResponse = {
      id: updatedUser.id,
      nombre: updatedUser.primer_nombre,
      apellidos: updatedUser.primer_apellido,
      email: updatedUser.email,
      correoRecuperacion: updatedUser.correoRecuperacion,
      rol: Number(updatedUser.rol) === 1 ? 'Administrador' : 'Trabajador',
      fincas,
      cultivos,
      modulos: updatedUser.modulos,
    }

    res.json({
      success: true,
      message: 'Usuario actualizado exitosamente',
      data: userResponse,
    })
  } catch (error) {
    console.error('Error en updateUserController:', error)
    if (error?.code === 'MODULE_CATALOG_INCOMPLETE') {
      return res.status(503).json({
        success: false,
        message: 'No está configurado el catálogo de módulos. Aplica la migración 007-seed-user-access-modules.up.sql y vuelve a intentar.',
      })
    }
    if (isDuplicateUserEmail(error)) {
      return res.status(409).json({
        success: false,
        message: 'Ese correo ya está asignado a otro usuario. Usa un correo diferente.',
      })
    }
    res.status(500).json({
      success: false,
      message: 'Error al actualizar el usuario',
    })
  }
}

export async function deleteUserController(req, res) {
  try {
    const { id } = req.params
    const deletedUser = await deleteUser(id)

    if (!deletedUser) {
      return res.status(404).json({
        success: false,
        message: 'Usuario no encontrado',
      })
    }

    res.json({
      success: true,
      message: 'Usuario eliminado exitosamente',
      data: { id: deletedUser.id },
    })
  } catch (error) {
    console.error('Error en deleteUserController:', error)
    res.status(500).json({
      success: false,
      message: 'Error al eliminar el usuario',
    })
  }
}

export async function changeUserStateController(req, res) {
  try {
    const { id } = req.params;
    const { nuevoEstado, motivo } = req.body;
    const usuarioId = req.user?.id;

    if (!nuevoEstado || !['ACTIVO', 'DESACTIVADO'].includes(nuevoEstado)) {
      return res.status(400).json({
        success: false,
        message: 'Estado inválido',
      });
    }
    if (!motivo || !motivo.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Motivo es obligatorio',
      });
    }
    if (!usuarioId) {
      return res.status(401).json({
        success: false,
        message: 'Usuario no autenticado',
      });
    }

    const updatedUser = await changeUserState(id, nuevoEstado);
    if (!updatedUser) {
      return res.status(404).json({
        success: false,
        message: 'Usuario no encontrado',
      });
    }

    res.json({
      success: true,
      message: 'Estado del usuario actualizado exitosamente',
      data: {
        id: updatedUser.id,
        email: updatedUser.email,
        estado_registro: updatedUser.estado_registro,
      },
    });
  } catch (error) {
    console.error('Error en changeUserStateController:', error);
    res.status(500).json({
      success: false,
      message: 'Error al cambiar el estado del usuario',
    });
  }
}

export async function getAllUsers(req, res) {
  try {
    const estado = req.query.estado || 'ACTIVO';
    const usuarios = await fetchAllUsers(estado);
    const usersWithRoleLabel = usuarios.map((usuario) => ({
      id: usuario.id,
      nombre: usuario.primer_nombre,
      apellidos: usuario.primer_apellido,
      email: usuario.email,
      correoRecuperacion: usuario.correoRecuperacion,
      rol: Number(usuario.rol) === 1 ? 'Administrador' : 'Trabajador',
      estado_registro: usuario.estado_registro,
      fincas: usuario.fincas || [],
      cultivos: usuario.cultivos || [],
      modulos: usuario.modulos || [],
    }));

    res.json({
      success: true,
      data: usersWithRoleLabel,
    });
  } catch (error) {
    console.error('Error en getAllUsers:', error);
    res.status(500).json({
      success: false,
      message: 'Error al obtener los usuarios',
    });
  }
}

// Refresh Token - Generar nuevo Access Token
export async function refreshToken(req, res) {
  try {
    const token = req.cookies.refreshToken;

    if (!token) {
      return res.status(401).json({
        success: false,
        message: 'Refresh token no encontrado',
      });
    }

    // Verificar que el refresh token sea válido
    let decoded;
    try {
      decoded = jwt.verify(token, JWT_CONFIG.REFRESH_TOKEN_SECRET);
    } catch (error) {
      return res.status(401).json({
        success: false,
        message: 'Refresh token inválido o expirado',
      });
    }

    // Verificar que la sesión existe en la BD
    const sesion = await verificarSesion(decoded.id, token);

    if (!sesion) {
      return res.status(401).json({
        success: false,
        message: 'Sesión no válida',
      });
    }

    // Obtener datos del usuario
    const usuario = await findUserByEmail(decoded.email);

    if (!usuario) {
      return res.status(404).json({
        success: false,
        message: 'Usuario no encontrado',
      });
    }

    // Generar nuevo Access Token
    const newAccessToken = generarAccessToken(usuario);

    res.json({
      success: true,
      message: 'Access token renovado',
      data: {
        accessToken: newAccessToken,
        id: usuario.id,
        email: usuario.email,
        nombre: usuario.nombre,
        apellidos: usuario.apellidos || '',
        role: Number(usuario.rol) === 1 ? 'admin' : 'worker',
      },
    });
  } catch (error) {
    console.error('[refreshToken] ❌ ERROR:', error);
    res.status(500).json({
      success: false,
      message: 'Error al renovar el token',
    });
  }
}

// Logout - Cerrar sesión
export async function logout(req, res) {
  try {
    const token = req.cookies.refreshToken;

    if (token) {
      try {
        const decoded = jwt.verify(token, JWT_CONFIG.REFRESH_TOKEN_SECRET);
        const sesion = await verificarSesion(decoded.id, token);

        if (sesion) {
          await cerrarSesion(sesion.id_sesion);
        }
      } catch (error) {
        console.error('Error al cerrar sesión en BD:', error);
      }
    }

    // Limpiar la cookie
    res.clearCookie('refreshToken', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
      path: '/',
    });

    res.json({
      success: true,
      message: 'Sesión cerrada correctamente',
    });
  } catch (error) {
    console.error('Error en logout:', error);
    res.status(500).json({
      success: false,
      message: 'Error al cerrar sesión',
    });
  }
}

// Obtener sesiones activas del usuario (para panel de dispositivos)
export async function obtenerMisSesiones(req, res) {
  try {
    const userId = req.user.id; // Del middleware de verificación

    const sesiones = await obtenerSesionesActivas(userId);

    res.json({
      success: true,
      data: sesiones,
    });
  } catch (error) {
    console.error('Error en obtenerMisSesiones:', error);
    res.status(500).json({
      success: false,
      message: 'Error al obtener las sesiones',
    });
  }
}
