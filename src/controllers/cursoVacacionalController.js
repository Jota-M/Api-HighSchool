// controllers/cursoVacacionalController.js
import { pool } from '../db/pool.js';
import { PaqueteVacacional, PeriodoVacacional, CursoVacacional, PagoVacacional, InscripcionVacacional } from '../models/CursoVacacional.js';
import CursoVacacionalService from '../services/cursoVacacionalService.js';
import { generarQR, consultarEstado, inhabilitarQR, formatearFechaSIP, truncarGlosa } from '../services/sipService.js';
import ActividadLog from '../models/actividadLog.js';
import RequestInfo from '../utils/requestInfo.js';
import UploadImage from '../utils/uploadImage.js';

const CALLBACK_URL = process.env.CALLBACK_URL || 'https://api-highschool-5ujz.onrender.com';
const EXPIRACION_QR_MINUTOS = 30;

class CursoVacacionalController {
  // ==========================================
  // PAQUETES VACACIONALES
  // ==========================================

  static async listarPaquetes(req, res) {
    try {
      const esPublico = req.path.startsWith('/publico');
      const { search, activo, periodo_vacacional_id, tipo_regla } = req.query;

      const paquetes = await PaqueteVacacional.findAll({
        soloActivos: esPublico,
        search,
        periodo_vacacional_id: periodo_vacacional_id ? parseInt(periodo_vacacional_id, 10) : undefined,
        tipo_regla: tipo_regla || undefined,
        activo: activo === 'true' ? true : activo === 'false' ? false : undefined,
      });

      res.json({
        success: true,
        data: paquetes
      });
    } catch (error) {
      console.error('Error al listar paquetes:', error);
      res.status(500).json({
        success: false,
        message: 'Error al listar paquetes: ' + error.message
      });
    }
  }

  static async obtenerPaquete(req, res) {
    try {
      const { id } = req.params;
      const esPublico = req.path.startsWith('/publico');

      const paquete = await PaqueteVacacional.findById(id, {
        incluirInactivos: !esPublico
      });
      if (!paquete) {
        return res.status(404).json({
          success: false,
          message: 'Paquete no encontrado'
        });
      }

      res.json({
        success: true,
        data: paquete
      });
    } catch (error) {
      console.error('Error al obtener paquete:', error);
      res.status(500).json({
        success: false,
        message: 'Error al obtener paquete: ' + error.message
      });
    }
  }

  static async crearPaquete(req, res) {
    try {
      const {
        periodo_vacacional_id,
        nombre,
        tipo_regla = 'paquete_fijo',
        cantidad_cursos,
        precio,
        descripcion,
        activo,
      } = req.body;

      if (!periodo_vacacional_id) {
        return res.status(400).json({
          success: false,
          message: 'El periodo vacacional es obligatorio'
        });
      }

      const periodoExiste = await PeriodoVacacional.findById(periodo_vacacional_id);
      if (!periodoExiste) {
        return res.status(404).json({
          success: false,
          message: 'Periodo vacacional no encontrado'
        });
      }

      if (!nombre || !nombre.trim()) {
        return res.status(400).json({
          success: false,
          message: 'El nombre del paquete o tarifa es obligatorio'
        });
      }

      const tiposValidos = ['paquete_fijo', 'precio_unitario_desde'];
      if (!tiposValidos.includes(tipo_regla)) {
        return res.status(400).json({
          success: false,
          message: 'Tipo de regla inválido (paquete_fijo / precio_unitario_desde)'
        });
      }

      const cantidad = parseInt(cantidad_cursos, 10);
      if (isNaN(cantidad) || cantidad <= 0) {
        return res.status(400).json({
          success: false,
          message: 'La cantidad de cursos debe ser mayor a 0'
        });
      }

      const precioNum = parseFloat(precio);
      if (isNaN(precioNum) || precioNum < 0) {
        return res.status(400).json({
          success: false,
          message: 'El precio debe ser mayor o igual a 0'
        });
      }

      const paquete = await PaqueteVacacional.create({
        periodo_vacacional_id,
        nombre,
        tipo_regla,
        cantidad_cursos: cantidad,
        precio: precioNum,
        descripcion,
        activo
      });

      const detalleRegla =
        paquete.tipo_regla === 'precio_unitario_desde'
          ? `Desde ${paquete.cantidad_cursos} cursos - Bs. ${paquete.precio}/curso`
          : `${paquete.cantidad_cursos} cursos - Bs. ${paquete.precio}`;

      const reqInfo = RequestInfo.extract(req);
      await ActividadLog.create({
        usuario_id: req.user.id,
        accion: 'crear_paquete_vacacional',
        modulo: 'curso_vacacional',
        tabla_afectada: 'paquete_vacacional',
        registro_id: paquete.id,
        datos_nuevos: paquete,
        ip_address: reqInfo.ip,
        user_agent: reqInfo.userAgent,
        resultado: 'exitoso',
        mensaje: `Regla de tarifa vacacional creada: ${paquete.nombre} (${detalleRegla})`
      });

      res.status(201).json({
        success: true,
        message: 'Paquete vacacional creado exitosamente',
        data: paquete
      });
    } catch (error) {
      console.error('Error al crear paquete:', error);
      res.status(500).json({
        success: false,
        message: 'Error al crear paquete: ' + error.message
      });
    }
  }

  static async actualizarPaquete(req, res) {
    try {
      const { id } = req.params;
      const {
        periodo_vacacional_id,
        nombre,
        tipo_regla,
        cantidad_cursos,
        precio,
        descripcion,
        activo,
      } = req.body;

      const paqueteExistente = await PaqueteVacacional.findById(id, { incluirInactivos: true });
      if (!paqueteExistente) {
        return res.status(404).json({
          success: false,
          message: 'Paquete no encontrado'
        });
      }

      if (periodo_vacacional_id !== undefined) {
        const periodoExiste = await PeriodoVacacional.findById(periodo_vacacional_id);
        if (!periodoExiste) {
          return res.status(404).json({
            success: false,
            message: 'Periodo vacacional no encontrado'
          });
        }
      }

      if (nombre !== undefined && !nombre.trim()) {
        return res.status(400).json({
          success: false,
          message: 'El nombre del paquete no puede estar vacío'
        });
      }

      if (tipo_regla !== undefined && !['paquete_fijo', 'precio_unitario_desde'].includes(tipo_regla)) {
        return res.status(400).json({
          success: false,
          message: 'Tipo de regla inválido (paquete_fijo / precio_unitario_desde)'
        });
      }

      if (cantidad_cursos !== undefined) {
        const cantidad = parseInt(cantidad_cursos, 10);
        if (isNaN(cantidad) || cantidad <= 0) {
          return res.status(400).json({
            success: false,
            message: 'La cantidad de cursos debe ser mayor a 0'
          });
        }
      }

      if (precio !== undefined) {
        const precioNum = parseFloat(precio);
        if (isNaN(precioNum) || precioNum < 0) {
          return res.status(400).json({
            success: false,
            message: 'El precio debe ser mayor o igual a 0'
          });
        }
      }

      const paqueteActualizado = await PaqueteVacacional.update(id, {
        periodo_vacacional_id,
        nombre,
        tipo_regla,
        cantidad_cursos,
        precio,
        descripcion,
        activo
      });

      const detalleRegla =
        paqueteActualizado.tipo_regla === 'precio_unitario_desde'
          ? `Desde ${paqueteActualizado.cantidad_cursos} cursos - Bs. ${paqueteActualizado.precio}/curso`
          : `${paqueteActualizado.cantidad_cursos} cursos - Bs. ${paqueteActualizado.precio}`;

      const reqInfo = RequestInfo.extract(req);
      await ActividadLog.create({
        usuario_id: req.user.id,
        accion: 'actualizar_paquete_vacacional',
        modulo: 'curso_vacacional',
        tabla_afectada: 'paquete_vacacional',
        registro_id: parseInt(id, 10),
        datos_anteriores: paqueteExistente,
        datos_nuevos: paqueteActualizado,
        ip_address: reqInfo.ip,
        user_agent: reqInfo.userAgent,
        resultado: 'exitoso',
        mensaje: `Regla de tarifa vacacional actualizada: ${paqueteActualizado.nombre} (${detalleRegla})`
      });

      res.json({
        success: true,
        message: 'Paquete vacacional actualizado exitosamente',
        data: paqueteActualizado
      });
    } catch (error) {
      console.error('Error al actualizar paquete:', error);
      res.status(500).json({
        success: false,
        message: 'Error al actualizar paquete: ' + error.message
      });
    }
  }

  static async eliminarPaquete(req, res) {
    try {
      const { id } = req.params;

      const paquete = await PaqueteVacacional.findById(id, { incluirInactivos: true });
      if (!paquete) {
        return res.status(404).json({
          success: false,
          message: 'Paquete no encontrado'
        });
      }

      await PaqueteVacacional.softDelete(id);

      const reqInfo = RequestInfo.extract(req);
      await ActividadLog.create({
        usuario_id: req.user.id,
        accion: 'eliminar_paquete_vacacional',
        modulo: 'curso_vacacional',
        tabla_afectada: 'paquete_vacacional',
        registro_id: parseInt(id, 10),
        datos_anteriores: paquete,
        ip_address: reqInfo.ip,
        user_agent: reqInfo.userAgent,
        resultado: 'exitoso',
        mensaje: `Paquete vacacional eliminado: ${paquete.nombre}`
      });

      res.json({
        success: true,
        message: 'Paquete vacacional eliminado exitosamente'
      });
    } catch (error) {
      console.error('Error al eliminar paquete:', error);
      res.status(500).json({
        success: false,
        message: 'Error al eliminar paquete: ' + error.message
      });
    }
  }

  // ==========================================
  // PERIODOS VACACIONALES
  // ==========================================

  static async crearPeriodo(req, res) {
    try {
      const {
        nombre, codigo, tipo, anio, fecha_inicio, fecha_fin,
        fecha_inicio_inscripciones, fecha_fin_inscripciones,
        activo, permite_inscripciones, descripcion
      } = req.body;

      if (!nombre || !tipo || !anio || !fecha_inicio || !fecha_fin) {
        return res.status(400).json({
          success: false,
          message: 'Faltan datos obligatorios'
        });
      }

      if (!['verano', 'invierno'].includes(tipo)) {
        return res.status(400).json({
          success: false,
          message: 'Tipo de periodo inválido (verano/invierno)'
        });
      }

      const periodo = await PeriodoVacacional.create({
        nombre, codigo, tipo, anio, fecha_inicio, fecha_fin,
        fecha_inicio_inscripciones, fecha_fin_inscripciones,
        activo, permite_inscripciones, descripcion
      });

      const reqInfo = RequestInfo.extract(req);
      await ActividadLog.create({
        usuario_id: req.user.id,
        accion: 'crear_periodo_vacacional',
        modulo: 'curso_vacacional',
        tabla_afectada: 'periodo_vacacional',
        registro_id: periodo.id,
        datos_nuevos: periodo,
        ip_address: reqInfo.ip,
        user_agent: reqInfo.userAgent,
        resultado: 'exitoso',
        mensaje: `Periodo vacacional creado: ${periodo.nombre}`
      });

      res.status(201).json({
        success: true,
        message: 'Periodo vacacional creado exitosamente',
        data: periodo
      });
    } catch (error) {
      console.error('Error al crear periodo:', error);
      res.status(500).json({
        success: false,
        message: 'Error al crear periodo: ' + error.message
      });
    }
  }

  static async listarPeriodos(req, res) {
    try {
      const { page, limit, search, tipo, anio, activo } = req.query;

      const result = await PeriodoVacacional.findAll({
        page: parseInt(page) || 1,
        limit: parseInt(limit) || 10,
        search,
        tipo,
        anio: anio ? parseInt(anio) : undefined,
        activo: activo === 'true' ? true : activo === 'false' ? false : undefined
      });

      res.json({
        success: true,
        data: result.periodos,
        paginacion: result.paginacion
      });
    } catch (error) {
      console.error('Error al listar periodos:', error);
      res.status(500).json({
        success: false,
        message: 'Error al listar periodos: ' + error.message
      });
    }
  }

  static async obtenerPeriodo(req, res) {
    try {
      const { id } = req.params;

      const periodo = await PeriodoVacacional.findById(id);
      if (!periodo) {
        return res.status(404).json({
          success: false,
          message: 'Periodo no encontrado'
        });
      }

      res.json({
        success: true,
        data: periodo
      });
    } catch (error) {
      console.error('Error al obtener periodo:', error);
      res.status(500).json({
        success: false,
        message: 'Error al obtener periodo: ' + error.message
      });
    }
  }

  static async actualizarPeriodo(req, res) {
    try {
      const { id } = req.params;
      const {
        nombre, tipo, anio, fecha_inicio, fecha_fin,
        fecha_inicio_inscripciones, fecha_fin_inscripciones,
        activo, permite_inscripciones, descripcion
      } = req.body;

      const periodoExistente = await PeriodoVacacional.findById(id);
      if (!periodoExistente) {
        return res.status(404).json({
          success: false,
          message: 'Periodo no encontrado'
        });
      }

      const periodoActualizado = await PeriodoVacacional.update(id, {
        nombre, tipo, anio, fecha_inicio, fecha_fin,
        fecha_inicio_inscripciones, fecha_fin_inscripciones,
        activo, permite_inscripciones, descripcion
      });

      const reqInfo = RequestInfo.extract(req);
      await ActividadLog.create({
        usuario_id: req.user.id,
        accion: 'actualizar_periodo_vacacional',
        modulo: 'curso_vacacional',
        tabla_afectada: 'periodo_vacacional',
        registro_id: id,
        datos_anteriores: periodoExistente,
        datos_nuevos: periodoActualizado,
        ip_address: reqInfo.ip,
        user_agent: reqInfo.userAgent,
        resultado: 'exitoso',
        mensaje: `Periodo actualizado: ${periodoActualizado.nombre}`
      });

      res.json({
        success: true,
        message: 'Periodo actualizado exitosamente',
        data: periodoActualizado
      });
    } catch (error) {
      console.error('Error al actualizar periodo:', error);
      res.status(500).json({
        success: false,
        message: 'Error al actualizar periodo: ' + error.message
      });
    }
  }

  static async eliminarPeriodo(req, res) {
    try {
      const { id } = req.params;

      const periodo = await PeriodoVacacional.findById(id);
      if (!periodo) {
        return res.status(404).json({
          success: false,
          message: 'Periodo no encontrado'
        });
      }

      await PeriodoVacacional.softDelete(id);

      const reqInfo = RequestInfo.extract(req);
      await ActividadLog.create({
        usuario_id: req.user.id,
        accion: 'eliminar_periodo_vacacional',
        modulo: 'curso_vacacional',
        tabla_afectada: 'periodo_vacacional',
        registro_id: id,
        datos_anteriores: periodo,
        ip_address: reqInfo.ip,
        user_agent: reqInfo.userAgent,
        resultado: 'exitoso',
        mensaje: `Periodo eliminado: ${periodo.nombre}`
      });

      res.json({
        success: true,
        message: 'Periodo eliminado exitosamente'
      });
    } catch (error) {
      console.error('Error al eliminar periodo:', error);
      res.status(500).json({
        success: false,
        message: 'Error al eliminar periodo: ' + error.message
      });
    }
  }

  static async obtenerPeriodoActivo(req, res) {
    try {
      const periodo = await PeriodoVacacional.getActivo();
      
      if (!periodo) {
        return res.status(404).json({
          success: false,
          message: 'No hay periodo activo disponible para inscripciones'
        });
      }

      res.json({
        success: true,
        data: periodo
      });
    } catch (error) {
      console.error('Error al obtener periodo activo:', error);
      res.status(500).json({
        success: false,
        message: 'Error al obtener periodo activo: ' + error.message
      });
    }
  }

  // ==========================================
  // CURSOS VACACIONALES (CON FOTO)
  // ==========================================

  static async crearCurso(req, res) {
    let foto_url = null;
    let foto_public_id = null;

    try {
      const {
        periodo_vacacional_id, materia_id, grado_id, nombre, codigo,
        descripcion, fecha_inicio, fecha_fin, dias_semana, hora_inicio,
        hora_fin, cupos_totales, costo, aula, requisitos, activo
      } = req.body;

      if (!periodo_vacacional_id || !nombre || !fecha_inicio || !fecha_fin || !cupos_totales || !costo) {
        return res.status(400).json({
          success: false,
          message: 'Faltan datos obligatorios'
        });
      }

      if (cupos_totales <= 0) {
        return res.status(400).json({
          success: false,
          message: 'Los cupos deben ser mayor a 0'
        });
      }

      if (req.file) {
        if (!UploadImage.isValidImage(req.file)) {
          return res.status(400).json({
            success: false,
            message: 'Solo se permiten archivos de imagen (jpg, png, gif, webp)'
          });
        }

        if (!UploadImage.isValidSize(req.file, 5)) {
          return res.status(400).json({
            success: false,
            message: 'La imagen es muy grande (máximo 5MB)'
          });
        }

        const uploadResult = await UploadImage.uploadFromBuffer(
          req.file.buffer,
          'cursos_vacacionales',
          `curso_${Date.now()}`
        );

        foto_url = uploadResult.url;
        foto_public_id = uploadResult.public_id;
      }

      const curso = await CursoVacacional.create({
        periodo_vacacional_id, materia_id, grado_id, nombre, codigo,
        descripcion, fecha_inicio, fecha_fin, dias_semana, hora_inicio,
        hora_fin, cupos_totales, costo, aula, requisitos, activo,
        foto_url, foto_public_id
      });

      const reqInfo = RequestInfo.extract(req);
      await ActividadLog.create({
        usuario_id: req.user.id,
        accion: 'crear_curso_vacacional',
        modulo: 'curso_vacacional',
        tabla_afectada: 'curso_vacacional',
        registro_id: curso.id,
        datos_nuevos: curso,
        ip_address: reqInfo.ip,
        user_agent: reqInfo.userAgent,
        resultado: 'exitoso',
        mensaje: `Curso creado: ${curso.nombre}`
      });

      res.status(201).json({
        success: true,
        message: 'Curso creado exitosamente',
        data: curso
      });
    } catch (error) {
      console.error('Error al crear curso:', error);

      if (foto_public_id) {
        try {
          await UploadImage.deleteImage(foto_public_id);
        } catch (err) {
          console.error('Error al eliminar foto:', err);
        }
      }

      res.status(500).json({
        success: false,
        message: 'Error al crear curso: ' + error.message
      });
    }
  }

  static async listarCursos(req, res) {
    try {
      const { page, limit, search, periodo_vacacional_id, grado_id, activo, con_cupos } = req.query;

      const result = await CursoVacacional.findAll({
        page: parseInt(page) || 1,
        limit: parseInt(limit) || 10,
        search,
        periodo_vacacional_id: periodo_vacacional_id ? parseInt(periodo_vacacional_id) : undefined,
        grado_id: grado_id ? parseInt(grado_id) : undefined,
        activo: activo === 'true' ? true : activo === 'false' ? false : undefined,
        con_cupos: con_cupos === 'true'
      });

      res.json({
        success: true,
        data: result.cursos,
        paginacion: result.paginacion
      });
    } catch (error) {
      console.error('Error al listar cursos:', error);
      res.status(500).json({
        success: false,
        message: 'Error al listar cursos: ' + error.message
      });
    }
  }

  static async obtenerCurso(req, res) {
    try {
      const { id } = req.params;

      const curso = await CursoVacacional.findById(id);
      if (!curso) {
        return res.status(404).json({
          success: false,
          message: 'Curso no encontrado'
        });
      }

      res.json({
        success: true,
        data: curso
      });
    } catch (error) {
      console.error('Error al obtener curso:', error);
      res.status(500).json({
        success: false,
        message: 'Error al obtener curso: ' + error.message
      });
    }
  }

  static async actualizarCurso(req, res) {
    let nueva_foto_url = null;
    let nueva_foto_public_id = null;

    try {
      const { id } = req.params;
      const {
        nombre, descripcion, fecha_inicio, fecha_fin, dias_semana,
        hora_inicio, hora_fin, cupos_totales, costo, aula, requisitos, activo
      } = req.body;

      const cursoExistente = await CursoVacacional.findById(id);
      if (!cursoExistente) {
        return res.status(404).json({
          success: false,
          message: 'Curso no encontrado'
        });
      }

      if (req.file) {
        if (!UploadImage.isValidImage(req.file)) {
          return res.status(400).json({
            success: false,
            message: 'Solo se permiten archivos de imagen (jpg, png, gif, webp)'
          });
        }

        if (!UploadImage.isValidSize(req.file, 5)) {
          return res.status(400).json({
            success: false,
            message: 'La imagen es muy grande (máximo 5MB)'
          });
        }

        const uploadResult = await UploadImage.uploadFromBuffer(
          req.file.buffer,
          'cursos_vacacionales',
          `curso_${Date.now()}`
        );

        nueva_foto_url = uploadResult.url;
        nueva_foto_public_id = uploadResult.public_id;

        if (cursoExistente.foto_public_id) {
          try {
            await UploadImage.deleteImage(cursoExistente.foto_public_id);
          } catch (err) {
            console.error('Error al eliminar foto anterior:', err);
          }
        }
      }

      const cursoActualizado = await CursoVacacional.update(id, {
        nombre, descripcion, fecha_inicio, fecha_fin, dias_semana,
        hora_inicio, hora_fin, cupos_totales, costo, aula, requisitos, activo,
        foto_url: nueva_foto_url,
        foto_public_id: nueva_foto_public_id
      });

      const reqInfo = RequestInfo.extract(req);
      await ActividadLog.create({
        usuario_id: req.user.id,
        accion: 'actualizar_curso_vacacional',
        modulo: 'curso_vacacional',
        tabla_afectada: 'curso_vacacional',
        registro_id: id,
        datos_anteriores: cursoExistente,
        datos_nuevos: cursoActualizado,
        ip_address: reqInfo.ip,
        user_agent: reqInfo.userAgent,
        resultado: 'exitoso',
        mensaje: `Curso actualizado: ${cursoActualizado.nombre}`
      });

      res.json({
        success: true,
        message: 'Curso actualizado exitosamente',
        data: cursoActualizado
      });
    } catch (error) {
      console.error('Error al actualizar curso:', error);

      if (nueva_foto_public_id) {
        try {
          await UploadImage.deleteImage(nueva_foto_public_id);
        } catch (err) {
          console.error('Error al eliminar nueva foto:', err);
        }
      }

      res.status(500).json({
        success: false,
        message: 'Error al actualizar curso: ' + error.message
      });
    }
  }

  static async eliminarCurso(req, res) {
    try {
      const { id } = req.params;

      const curso = await CursoVacacional.findById(id);
      if (!curso) {
        return res.status(404).json({
          success: false,
          message: 'Curso no encontrado'
        });
      }

      const resultDelete = await CursoVacacional.softDelete(id);

      if (resultDelete.foto_public_id) {
        try {
          await UploadImage.deleteImage(resultDelete.foto_public_id);
        } catch (err) {
          console.error('Error al eliminar foto:', err);
        }
      }

      const reqInfo = RequestInfo.extract(req);
      await ActividadLog.create({
        usuario_id: req.user.id,
        accion: 'eliminar_curso_vacacional',
        modulo: 'curso_vacacional',
        tabla_afectada: 'curso_vacacional',
        registro_id: id,
        datos_anteriores: curso,
        ip_address: reqInfo.ip,
        user_agent: reqInfo.userAgent,
        resultado: 'exitoso',
        mensaje: `Curso eliminado: ${curso.nombre}`
      });

      res.json({
        success: true,
        message: 'Curso eliminado exitosamente'
      });
    } catch (error) {
      console.error('Error al eliminar curso:', error);
      res.status(500).json({
        success: false,
        message: 'Error al eliminar curso: ' + error.message
      });
    }
  }

  static async eliminarFotoCurso(req, res) {
    try {
      const { id } = req.params;

      const curso = await CursoVacacional.findById(id);
      if (!curso) {
        return res.status(404).json({
          success: false,
          message: 'Curso no encontrado'
        });
      }

      if (!curso.foto_public_id) {
        return res.status(404).json({
          success: false,
          message: 'El curso no tiene foto'
        });
      }

      await UploadImage.deleteImage(curso.foto_public_id);
      const cursoActualizado = await CursoVacacional.deleteFoto(id);

      const reqInfo = RequestInfo.extract(req);
      await ActividadLog.create({
        usuario_id: req.user.id,
        accion: 'eliminar_foto_curso_vacacional',
        modulo: 'curso_vacacional',
        tabla_afectada: 'curso_vacacional',
        registro_id: id,
        datos_anteriores: { foto_url: curso.foto_url, foto_public_id: curso.foto_public_id },
        datos_nuevos: { foto_url: null, foto_public_id: null },
        ip_address: reqInfo.ip,
        user_agent: reqInfo.userAgent,
        resultado: 'exitoso',
        mensaje: `Foto eliminada del curso: ${curso.nombre}`
      });

      res.json({
        success: true,
        message: 'Foto eliminada exitosamente',
        data: cursoActualizado
      });
    } catch (error) {
      console.error('Error al eliminar foto:', error);
      res.status(500).json({
        success: false,
        message: 'Error al eliminar foto: ' + error.message
      });
    }
  }

  // ==========================================
  // COTIZACIÓN DINÁMICA (PÚBLICO Y ADMIN)
  // ==========================================

  static async cotizar(req, res) {
    try {
      const { cursos = [], periodo_vacacional_id, ci } = req.body || {};

      if (!Array.isArray(cursos)) {
        return res.status(400).json({
          success: false,
          message: 'El campo "cursos" debe ser un arreglo de IDs'
        });
      }

      const cursosIds = [
        ...new Set(
          cursos
            .map((id) => parseInt(id, 10))
            .filter((id) => !isNaN(id) && id > 0)
        ),
      ];

      if (cursosIds.length !== cursos.length) {
        return res.status(400).json({
          success: false,
          message: 'Los cursos enviados contienen duplicados o IDs inválidos'
        });
      }

      const cotizacion = await CursoVacacionalService.cotizarInscripcion({
        cursosIds,
        periodo_vacacional_id: periodo_vacacional_id
          ? parseInt(periodo_vacacional_id, 10)
          : null,
        ci: ci ? String(ci).trim() : null,
      });

      res.json({
        success: true,
        data: cotizacion,
      });
    } catch (error) {
      const status = error.status || 500;
      console.error('Error al cotizar inscripción vacacional:', error);
      res.status(status).json({
        success: false,
        message: error.message || 'Error al cotizar inscripción',
      });
    }
  }

  // ==========================================
  // CONFIGURACIÓN DE PAGO PÚBLICO (QR ESTÁTICO / SIP QR)
  // ==========================================

  static async obtenerConfigPago(req, res) {
    const rawModo = (process.env.VACACIONAL_MODO_PAGO || 'qr_estatico').trim().toLowerCase();
    const modo_pago = rawModo === 'qr' ? 'qr' : 'qr_estatico';

    res.json({
      success: true,
      data: {
        modo_pago,
        qr_estatico_activo: true,
        sip_activo: modo_pago === 'qr',
      },
    });
  }

  // ==========================================
  // INSCRIPCIONES CON CARRITO LIBRE Y TARIFAS DINÁMICAS (QR ESTÁTICO + SIP QR + EFECTIVO)
  // ==========================================

  static async inscribir(req, res) {
    const client = await pool.connect();
    let comprobantePublicId = null;

    try {
      await client.query('BEGIN');

      let cursos;
      try {
        cursos = typeof req.body.cursos === 'string'
          ? JSON.parse(req.body.cursos)
          : req.body.cursos;
      } catch {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: 'El formato del campo "cursos" es inválido'
        });
      }

      const {
        nombres, apellido_paterno, apellido_materno,
        fecha_nacimiento, ci, genero, telefono, email, nombre_tutor,
        ci_tutor, telefono_tutor, parentesco_tutor,
        metodo_pago,
        numero_comprobante,
        observaciones_pago,
        observaciones
      } = req.body;

      if (!cursos || !Array.isArray(cursos) || cursos.length === 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: 'Debe seleccionar al menos un curso'
        });
      }

      const cursosUnicos = [...new Set(cursos.map((id) => parseInt(id, 10)).filter((id) => !isNaN(id) && id > 0))];
      if (cursosUnicos.length !== cursos.length) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: 'Los cursos seleccionados contienen duplicados o IDs inválidos'
        });
      }

      if (!nombres || !apellido_paterno || !fecha_nacimiento ||
          !nombre_tutor || !telefono_tutor) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: 'Faltan datos obligatorios del estudiante o tutor'
        });
      }

      const modoPublicoPorDefecto =
        (process.env.VACACIONAL_MODO_PAGO || 'qr_estatico').trim().toLowerCase() === 'qr'
          ? 'qr'
          : 'qr_estatico';
      const metodo = metodo_pago || (req.user ? 'efectivo' : modoPublicoPorDefecto);
      const metodosValidos = ['qr', 'qr_estatico', 'efectivo'];

      if (!metodosValidos.includes(metodo)) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: 'Método de pago inválido. Solo se permite qr, qr_estatico o efectivo'
        });
      }

      const esEfectivo = metodo === 'efectivo';
      const esQrEstatico = metodo === 'qr_estatico';

      if (esQrEstatico) {
        if (!numero_comprobante || !String(numero_comprobante).trim()) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            success: false,
            message: 'El número de comprobante es obligatorio'
          });
        }
        if (!req.file) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            success: false,
            message: 'Debe adjuntar la imagen del comprobante de pago'
          });
        }
        if (!UploadImage.isValidImage(req.file)) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            success: false,
            message: 'El comprobante debe ser una imagen válida (JPG, PNG, GIF o WEBP)'
          });
        }
        if (!UploadImage.isValidSize(req.file, 5)) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            success: false,
            message: 'La imagen del comprobante no puede superar los 5MB'
          });
        }
      }

      if (metodo === 'efectivo' && !req.user) {
        await client.query('ROLLBACK');
        return res.status(401).json({
          success: false,
          message: 'Los pagos en efectivo solo pueden ser registrados por administradores'
        });
      }

      // Ordenar IDs para lockear en orden determinístico y evitar deadlocks
      const cursosOrdenados = [...cursosUnicos].sort((a, b) => a - b);
      const cursosValidados = [];
      const periodosValidados = new Set();
      let periodoIdComun = null;

      for (const curso_id of cursosOrdenados) {
        const curso = await CursoVacacional.findByIdForUpdate(curso_id, client);
        if (!curso) {
          await client.query('ROLLBACK');
          return res.status(404).json({
            success: false,
            message: `Curso con ID ${curso_id} no encontrado`
          });
        }

        if (!curso.activo) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            success: false,
            message: `El curso "${curso.nombre}" no está activo`
          });
        }

        if (periodoIdComun === null) {
          periodoIdComun = curso.periodo_vacacional_id;
        } else if (curso.periodo_vacacional_id !== periodoIdComun) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            success: false,
            message: 'Todos los cursos seleccionados deben pertenecer al mismo periodo vacacional'
          });
        }

        if (!req.user && !periodosValidados.has(curso.periodo_vacacional_id)) {
          const validacionPeriodo = await CursoVacacionalService.validarPeriodoActivo(curso.periodo_vacacional_id);
          if (!validacionPeriodo.valido) {
            await client.query('ROLLBACK');
            return res.status(400).json({
              success: false,
              message: validacionPeriodo.mensaje
            });
          }
          periodosValidados.add(curso.periodo_vacacional_id);
        }

        if (curso.cupos_disponibles <= 0) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            success: false,
            message: `El curso "${curso.nombre}" no tiene cupos disponibles`
          });
        }

        if (ci && String(ci).trim()) {
          const dup = await CursoVacacionalService.verificarInscripcionDuplicada(curso_id, ci, client);
          if (dup.duplicada) {
            await client.query('ROLLBACK');
            return res.status(409).json({
              success: false,
              message: `El estudiante ya tiene una inscripción activa en "${curso.nombre}"`
            });
          }

          const conflicto = await CursoVacacionalService.verificarConflictoHorario(curso_id, ci, client);
          if (conflicto.conflicto) {
            await client.query('ROLLBACK');
            return res.status(409).json({
              success: false,
              message: `El horario de "${curso.nombre}" se cruza con "${conflicto.curso_conflictivo.nombre}"`
            });
          }
        }

        cursosValidados.push(curso);
      }

      if (cursosValidados.length > 1) {
        const cruceInterno = CursoVacacionalService.verificarConflictosEntreCursos(cursosValidados);
        if (cruceInterno.conflicto) {
          await client.query('ROLLBACK');
          return res.status(409).json({
            success: false,
            message: `Cruce de horario entre "${cruceInterno.cursoA.nombre}" y "${cruceInterno.cursoB.nombre}" (${cruceInterno.dias_comunes.join(', ')})`
          });
        }
      }

      // Calcular cotización oficial en el servidor (soporta paquetes fijos + tarifas por volumen acumulativas)
      const cotizacion = await CursoVacacionalService.cotizarInscripcion({
        cursosLista: cursosValidados,
        periodo_vacacional_id: periodoIdComun,
        ci: ci ? String(ci).trim() : null,
        client,
      });

      const montoCalculado = Number(cotizacion.monto_final);
      const paqueteIdAplicado = cotizacion.regla_aplicada?.id || null;

      if (!Number.isFinite(montoCalculado) || montoCalculado <= 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: 'El monto calculado de la inscripción debe ser mayor a 0'
        });
      }

      const codigo_grupo = await InscripcionVacacional.generateCodigoGrupo(client);

      const fechaLimite = (esEfectivo || esQrEstatico)
        ? null
        : new Date(Date.now() + EXPIRACION_QR_MINUTOS * 60 * 1000);

      const estadoInicial = esEfectivo ? 'pago_verificado' : 'pendiente';
      const pagoVerificado = esEfectivo;
      const verificadoPor = esEfectivo ? req.user.id : null;

      // Crear inscripciones por curso y reservar cupo
      const inscripciones = [];
      for (const curso_id of cursosUnicos) {
        const codigo_inscripcion = await InscripcionVacacional.generateCodigoInscripcion(
          curso_id,
          client
        );

        const inscripcion = await InscripcionVacacional.create({
          codigo_inscripcion,
          codigo_grupo,
          paquete_id: paqueteIdAplicado,
          curso_vacacional_id: curso_id,
          nombres,
          apellido_paterno,
          apellido_materno,
          fecha_nacimiento,
          ci: ci ? String(ci).trim() : null,
          genero,
          telefono,
          email,
          nombre_tutor,
          ci_tutor,
          telefono_tutor,
          parentesco_tutor,
          estado: estadoInicial,
          pago_verificado: pagoVerificado,
          verificado_por: verificadoPor,
          fecha_verificacion: pagoVerificado ? new Date() : null,
          fecha_limite_pago: fechaLimite,
          observaciones
        }, client);

        await CursoVacacional.incrementarCupo(curso_id, client);
        inscripciones.push(inscripcion);
      }

      let pagoCreado;
      let recibo_interno = null;
      let qrRespuesta = null;
      let comprobante_pago_url = null;
      const numeroComprobanteLimpio = numero_comprobante ? String(numero_comprobante).trim() : null;

      if (esEfectivo) {
        recibo_interno = await PagoVacacional.generateReciboInterno(client);
        pagoCreado = await PagoVacacional.createEfectivo({
          codigo_grupo,
          monto_pagado: montoCalculado,
          recibo_interno,
          registrado_por: req.user.id,
          observaciones: observaciones_pago || null,
        }, client);
      } else if (esQrEstatico) {
        const uploadResult = await UploadImage.uploadFromBuffer(
          req.file.buffer,
          'comprobantes_vacacionales',
          `comprobante_${codigo_grupo}_${Date.now()}`
        );
        comprobante_pago_url = uploadResult.url;
        comprobantePublicId = uploadResult.public_id;

        pagoCreado = await PagoVacacional.createQrEstatico({
          codigo_grupo,
          monto_pagado: montoCalculado,
          numero_referencia: numeroComprobanteLimpio,
          comprobante_pago_url,
          comprobante_public_id: comprobantePublicId,
          registrado_por: req.user?.id || null,
          observaciones: observaciones_pago || null,
        }, client);
      } else {
        const alias = `vac-${codigo_grupo}-${Date.now()}`;
        const glosa = truncarGlosa(`Vac ${codigo_grupo} ${apellido_paterno}`.trim());
        const fechaVencimiento = formatearFechaSIP(fechaLimite);
        const callbackUrl = `${CALLBACK_URL}/api/sip/callback-vacacional`;

        let qrData;
        try {
          qrData = await generarQR({
            alias,
            monto: montoCalculado,
            moneda: 'BOB',
            glosa,
            fechaVencimiento,
            callbackUrl,
          });
        } catch (sipError) {
          await client.query('ROLLBACK');
          console.error('[InscribirVacacional] Error de SIP:', sipError.message);
          return res.status(502).json({
            success: false,
            message: 'No se pudo generar el QR de pago en este momento. Intenta nuevamente.',
            detalle: sipError.message,
          });
        }

        pagoCreado = await PagoVacacional.createQrGenerado({
          codigo_grupo,
          monto_pagado: montoCalculado,
          qr_data: alias,
          qr_image_url: qrData.imagenQr,
          qr_expiracion: fechaLimite,
          transaccion_id: qrData.idQr,
          registrado_por: req.user?.id || null,
          observaciones: observaciones_pago || null,
        }, client);

        qrRespuesta = {
          imagenQr: qrData.imagenQr,
          alias,
          qr_expiracion: fechaLimite,
          bancoDestino: qrData.bancoDestino,
          cuentaDestino: qrData.cuentaDestino,
          fechaVencimiento: qrData.fechaVencimiento,
        };
      }

      await client.query('COMMIT');

      // Si el pago fue registrado en efectivo (confirmado al instante), enviar comprobante PDF por WhatsApp en segundo plano
      if (esEfectivo) {
        CursoVacacionalService.notificarPagoConfirmadoWhatsApp(codigo_grupo)
          .catch((err) => console.error('[VacacionalWhatsApp] Error en notificación efectivo:', err.message));
      } else if (esQrEstatico) {
        CursoVacacionalService.notificarComprobanteRecibidoWhatsApp(codigo_grupo)
          .catch((err) => console.error('[VacacionalWhatsApp] Error en notificación comprobante recibido:', err.message));
      }

      if (req.user) {
        const reqInfo = RequestInfo.extract(req);
        await ActividadLog.create({
          usuario_id: req.user.id,
          accion: 'crear_inscripcion_vacacional',
          modulo: 'curso_vacacional',
          tabla_afectada: 'inscripcion_vacacional',
          registro_id: inscripciones[0].id,
          datos_nuevos: {
            codigo_grupo,
            total_cursos: cursosUnicos.length,
            paquete_id: paqueteIdAplicado,
            regla_aplicada: cotizacion.regla_aplicada,
            cursos_previos: cotizacion.cursos_previos,
            metodo_pago: metodo,
            monto_pagado: montoCalculado,
            recibo_interno,
            codigo_pago: pagoCreado.codigo_pago,
          },
          ip_address: reqInfo.ip,
          user_agent: reqInfo.userAgent,
          resultado: 'exitoso',
          mensaje: `Inscripción grupal creada: ${codigo_grupo} - ${cursosUnicos.length} cursos - ${metodo}`
        });
      }

      res.status(201).json({
        success: true,
        message: esEfectivo
          ? 'Inscripción creada y pago en efectivo registrado exitosamente'
          : esQrEstatico
            ? 'Inscripción registrada. Tu comprobante está en revisión por administración.'
            : 'Inscripción reservada. Escanea el QR para completar el pago en los próximos 30 minutos.',
        data: {
          codigo_grupo,
          codigo_pago: pagoCreado.codigo_pago,
          recibo_interno,
          metodo_pago: metodo,
          monto_pagado: montoCalculado,
          total_cursos: inscripciones.length,
          inscripciones,
          cotizacion,
          requiere_verificacion: !esEfectivo,
          qr: qrRespuesta,
          comprobante_pago_url,
          numero_comprobante: numeroComprobanteLimpio,
        }
      });
    } catch (error) {
      await client.query('ROLLBACK');
      if (comprobantePublicId) {
        try {
          await UploadImage.deleteImage(comprobantePublicId);
        } catch (cleanupErr) {
          console.warn('[InscribirVacacional] No se pudo limpiar comprobante en Cloudinary:', cleanupErr.message);
        }
      }
      console.error('Error al inscribir:', error);

      res.status(500).json({
        success: false,
        message: 'Error al inscribir: ' + error.message
      });
    } finally {
      client.release();
    }
  }

  /**
   * GET /publico/inscripciones/grupo/:codigo_grupo/estado-qr (polling solo lectura)
   */
  static async verificarEstadoQR(req, res) {
    try {
      const { codigo_grupo } = req.params;
      const inscripciones = await InscripcionVacacional.findByCodigoGrupo(codigo_grupo);

      if (inscripciones.length === 0) {
        return res.status(404).json({
          success: false,
          message: 'Inscripción no encontrada'
        });
      }

      const primera = inscripciones[0];
      const pago = await PagoVacacional.findUltimoPorGrupo(codigo_grupo);

      let estado = 'PENDIENTE';
      if (inscripciones.every((i) => i.pago_verificado || ['pago_verificado', 'activo', 'completado'].includes(i.estado))) {
        estado = 'PAGADO';
      } else if (primera.estado === 'expirado' || pago?.qr_estado === 'expirado') {
        estado = 'EXPIRADO';
      } else if (primera.estado === 'rechazado' || pago?.qr_estado === 'cancelado') {
        estado = 'CANCELADO';
      } else if (pago?.qr_expiracion && new Date(pago.qr_expiracion) < new Date()) {
        estado = 'EXPIRADO';
      }

      res.json({
        success: true,
        data: {
          estado,
          codigo_grupo,
          qr_expiracion: pago?.qr_expiracion || primera.fecha_limite_pago || null,
          monto_pagado: Number(pago?.monto_pagado || primera.monto_pagado || 0),
          inscripcion_id_principal: primera.id,
          pago_verificado: Boolean(primera.pago_verificado),
          numero_referencia: pago?.numero_referencia || null,
        }
      });
    } catch (error) {
      console.error('Error al verificar estado QR vacacional:', error);
      res.status(500).json({
        success: false,
        message: 'Error al verificar estado del QR: ' + error.message
      });
    }
  }

  /**
   * POST /publico/inscripciones/grupo/:codigo_grupo/regenerar-qr
   */
  static async regenerarQR(req, res) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const { codigo_grupo } = req.params;
      const inscripciones = await InscripcionVacacional.findByCodigoGrupo(codigo_grupo, client);

      if (inscripciones.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({
          success: false,
          message: 'Inscripción no encontrada'
        });
      }

      const primera = inscripciones[0];
      if (primera.pago_verificado) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: 'Esta inscripción ya está pagada'
        });
      }

      if (primera.estado !== 'pendiente') {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: `No se puede regenerar QR para una inscripción en estado '${primera.estado}'`
        });
      }

      const pagoAnterior = await PagoVacacional.findUltimoPorGrupo(codigo_grupo, client);
      if (pagoAnterior?.qr_data && pagoAnterior.qr_estado === 'generado') {
        try {
          await inhabilitarQR(pagoAnterior.qr_data);
        } catch (sipErr) {
          console.warn(`[RegenerarQR] No se pudo inhabilitar QR previo ${pagoAnterior.qr_data}: ${sipErr.message}`);
        }
      }

      await PagoVacacional.marcarQrCanceladoPorGrupo(codigo_grupo, client);

      const montoCalculado = Number(pagoAnterior?.monto_pagado || primera.monto_pagado || 0);
      const fechaLimite = new Date(Date.now() + EXPIRACION_QR_MINUTOS * 60 * 1000);
      const alias = `vac-${codigo_grupo}-${Date.now()}`;
      const glosa = truncarGlosa(`Vac ${codigo_grupo} ${primera.apellido_paterno}`.trim());
      const fechaVencimiento = formatearFechaSIP(fechaLimite);
      const callbackUrl = `${CALLBACK_URL}/api/sip/callback-vacacional`;

      let qrData;
      try {
        qrData = await generarQR({
          alias,
          monto: montoCalculado,
          moneda: 'BOB',
          glosa,
          fechaVencimiento,
          callbackUrl,
        });
      } catch (sipError) {
        await client.query('ROLLBACK');
        return res.status(502).json({
          success: false,
          message: 'No se pudo generar el nuevo QR en este momento.',
          detalle: sipError.message,
        });
      }

      await client.query(
        `UPDATE inscripcion_vacacional
         SET fecha_limite_pago = $2,
             updated_at = CURRENT_TIMESTAMP
         WHERE codigo_grupo = $1 AND estado = 'pendiente' AND deleted_at IS NULL`,
        [codigo_grupo, fechaLimite]
      );

      await PagoVacacional.createQrGenerado({
        codigo_grupo,
        monto_pagado: montoCalculado,
        qr_data: alias,
        qr_image_url: qrData.imagenQr,
        qr_expiracion: fechaLimite,
        transaccion_id: qrData.idQr,
        registrado_por: req.user?.id || null,
        observaciones: pagoAnterior?.observaciones || null,
      }, client);

      await client.query('COMMIT');

      res.json({
        success: true,
        message: 'Nuevo QR generado exitosamente',
        data: {
          codigo_grupo,
          monto_pagado: montoCalculado,
          qr: {
            imagenQr: qrData.imagenQr,
            alias,
            qr_expiracion: fechaLimite,
            bancoDestino: qrData.bancoDestino,
            cuentaDestino: qrData.cuentaDestino,
            fechaVencimiento: qrData.fechaVencimiento,
          }
        }
      });
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('Error al regenerar QR vacacional:', error);
      res.status(500).json({
        success: false,
        message: 'Error al regenerar QR: ' + error.message
      });
    } finally {
      client.release();
    }
  }

  /**
   * POST /inscripciones/grupo/:codigo_grupo/consultar-sip (Plan B Admin)
   */
  static async consultarEstadoSIP(req, res) {
    try {
      const { codigo_grupo } = req.params;
      const pago = await PagoVacacional.findUltimoPorGrupo(codigo_grupo);

      if (!pago || pago.metodo_pago !== 'qr' || !pago.qr_data) {
        return res.status(404).json({
          success: false,
          message: 'No se encontró un QR SIP asociado a esta inscripción'
        });
      }

      if (pago.qr_estado === 'pagado') {
        return res.json({
          success: true,
          message: 'El pago ya se encuentra verificado',
          data: { estado_sip: 'PAGADO', confirmado: true, ya_pagado: true }
        });
      }

      const sipEstado = await consultarEstado(pago.qr_data);

      if (sipEstado.estadoActual === 'PAGADO') {
        const resultado = await CursoVacacionalService.confirmarPagoQrVacacional(
          {
            alias: pago.qr_data,
            idQr: sipEstado.idQr,
            numeroOrdenOriginante: sipEstado.numeroOrdenOriginante,
            monto: sipEstado.monto,
            moneda: sipEstado.moneda,
            nombreCliente: sipEstado.nombreCliente,
            documentoCliente: sipEstado.documentoCliente,
            cuentaCliente: sipEstado.cuentaCliente,
          },
          req.user?.id || null
        );

        if (req.user) {
          const reqInfo = RequestInfo.extract(req);
          await ActividadLog.create({
            usuario_id: req.user.id,
            accion: 'consultar_sip_vacacional',
            modulo: 'curso_vacacional',
            tabla_afectada: 'pago_vacacional',
            registro_id: pago.id,
            datos_nuevos: { codigo_grupo, sipEstado },
            ip_address: reqInfo.ip,
            user_agent: reqInfo.userAgent,
            resultado: 'exitoso',
            mensaje: `Pago QR confirmado vía consulta SIP: ${codigo_grupo}`
          });
        }

        return res.json({
          success: true,
          message: 'Pago confirmado desde SIP Banco BISA',
          data: {
            estado_sip: 'PAGADO',
            confirmado: resultado.procesado || resultado.yaProcesado,
            codigo_grupo
          }
        });
      }

      return res.json({
        success: true,
        message: `Estado actual en SIP: ${sipEstado.estadoActual}`,
        data: {
          estado_sip: sipEstado.estadoActual,
          confirmado: false,
          codigo_grupo
        }
      });
    } catch (error) {
      console.error('Error al consultar estado en SIP:', error);
      res.status(502).json({
        success: false,
        message: 'Error al consultar SIP: ' + error.message
      });
    }
  }

  static async listarInscripciones(req, res) {
    try {
      const { page, limit, search, curso_vacacional_id, periodo_vacacional_id, estado, pago_verificado, codigo_grupo } = req.query;

      const result = await InscripcionVacacional.findAll({
        page: parseInt(page) || 1,
        limit: parseInt(limit) || 10,
        search,
        curso_vacacional_id: curso_vacacional_id ? parseInt(curso_vacacional_id) : undefined,
        periodo_vacacional_id: periodo_vacacional_id ? parseInt(periodo_vacacional_id) : undefined,
        estado,
        pago_verificado: pago_verificado === 'true' ? true : pago_verificado === 'false' ? false : undefined,
        codigo_grupo
      });

      res.json({
        success: true,
        data: result.inscripciones,
        paginacion: result.paginacion
      });
    } catch (error) {
      console.error('Error al listar inscripciones:', error);
      res.status(500).json({
        success: false,
        message: 'Error al listar inscripciones: ' + error.message
      });
    }
  }

  static async obtenerInscripcion(req, res) {
    try {
      const { id } = req.params;

      const inscripcion = await InscripcionVacacional.findById(id);
      if (!inscripcion) {
        return res.status(404).json({
          success: false,
          message: 'Inscripción no encontrada'
        });
      }

      res.json({
        success: true,
        data: inscripcion
      });
    } catch (error) {
      console.error('Error al obtener inscripción:', error);
      res.status(500).json({
        success: false,
        message: 'Error al obtener inscripción: ' + error.message
      });
    }
  }

  static async obtenerInscripcionesPorGrupo(req, res) {
    try {
      const { codigo_grupo } = req.params;

      const inscripciones = await InscripcionVacacional.findByCodigoGrupo(codigo_grupo);
      
      if (inscripciones.length === 0) {
        return res.status(404).json({
          success: false,
          message: 'No se encontraron inscripciones con ese código de grupo'
        });
      }

      res.json({
        success: true,
        data: inscripciones
      });
    } catch (error) {
      console.error('Error al obtener inscripciones por grupo:', error);
      res.status(500).json({
        success: false,
        message: 'Error al obtener inscripciones: ' + error.message
      });
    }
  }

  static async verificarPago(req, res) {
    try {
      const { id } = req.params;

      const inscripcion = await InscripcionVacacional.findById(id);
      if (!inscripcion) {
        return res.status(404).json({
          success: false,
          message: 'Inscripción no encontrada'
        });
      }

      if (inscripcion.pago_verificado) {
        return res.status(400).json({
          success: false,
          message: 'El pago ya fue verificado anteriormente'
        });
      }

      const pago = await PagoVacacional.findUltimoPorGrupo(inscripcion.codigo_grupo);

      if (pago?.metodo_pago === 'qr_estatico') {
        const resultado = await CursoVacacionalService.verificarPagoManualVacacional(
          inscripcion.codigo_grupo,
          req.user.id
        );

        const reqInfo = RequestInfo.extract(req);
        await ActividadLog.create({
          usuario_id: req.user.id,
          accion: 'verificar_pago_vacacional',
          modulo: 'curso_vacacional',
          tabla_afectada: 'pago_vacacional',
          registro_id: resultado.pago.id,
          datos_nuevos: {
            codigo_grupo: inscripcion.codigo_grupo,
            metodo_pago: 'qr_estatico',
            numero_referencia: resultado.pago.numero_referencia,
            monto_pagado: resultado.pago.monto_pagado,
          },
          ip_address: reqInfo.ip,
          user_agent: reqInfo.userAgent,
          resultado: 'exitoso',
          mensaje: `Pago QR estático verificado manualmente: ${inscripcion.codigo_grupo}`,
        });

        return res.json({
          success: true,
          message: 'Pago por QR estático verificado exitosamente',
          data: resultado,
        });
      }

      req.params.codigo_grupo = inscripcion.codigo_grupo;
      return CursoVacacionalController.consultarEstadoSIP(req, res);
    } catch (error) {
      console.error('Error al verificar pago:', error);
      res.status(error.status || 500).json({
        success: false,
        message: 'Error al verificar pago: ' + error.message
      });
    }
  }

  static async cambiarEstado(req, res) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const { id } = req.params;
      const { estado, motivo_rechazo } = req.body;

      if (!estado) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: 'Debe proporcionar un estado'
        });
      }

      const estadosValidos = ['pendiente', 'pago_verificado', 'activo', 'completado', 'retirado', 'rechazado', 'expirado'];
      if (!estadosValidos.includes(estado)) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: 'Estado inválido'
        });
      }

      const inscripcionExistente = await InscripcionVacacional.findById(id);
      if (!inscripcionExistente) {
        await client.query('ROLLBACK');
        return res.status(404).json({
          success: false,
          message: 'Inscripción no encontrada'
        });
      }

      const estadosSinCupo = ['rechazado', 'retirado', 'expirado'];
      const teniaCupo = !estadosSinCupo.includes(inscripcionExistente.estado);
      const liberaCupo = estadosSinCupo.includes(estado);

      if (teniaCupo && liberaCupo) {
        await CursoVacacional.decrementarCupo(inscripcionExistente.curso_vacacional_id, client);
      } else if (!teniaCupo && !liberaCupo) {
        await CursoVacacional.incrementarCupo(inscripcionExistente.curso_vacacional_id, client);
      }

      const inscripcionActualizada = await InscripcionVacacional.changeStatus(id, estado, motivo_rechazo, client);

      await client.query('COMMIT');

      const reqInfo = RequestInfo.extract(req);
      await ActividadLog.create({
        usuario_id: req.user.id,
        accion: 'cambiar_estado_inscripcion_vacacional',
        modulo: 'curso_vacacional',
        tabla_afectada: 'inscripcion_vacacional',
        registro_id: id,
        datos_anteriores: inscripcionExistente,
        datos_nuevos: inscripcionActualizada,
        ip_address: reqInfo.ip,
        user_agent: reqInfo.userAgent,
        resultado: 'exitoso',
        mensaje: `Estado cambiado a ${estado}: ${inscripcionExistente.codigo_inscripcion}`
      });

      res.json({
        success: true,
        message: 'Estado actualizado exitosamente',
        data: inscripcionActualizada
      });
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('Error al cambiar estado:', error);
      res.status(500).json({
        success: false,
        message: 'Error al cambiar estado: ' + error.message
      });
    } finally {
      client.release();
    }
  }

  static async actualizarInscripcion(req, res) {
    try {
      const { id } = req.params;
      const {
        nombres, apellido_paterno, apellido_materno, fecha_nacimiento,
        ci, genero, telefono, email, nombre_tutor, ci_tutor, telefono_tutor,
        parentesco_tutor, observaciones
      } = req.body;

      const inscripcionExistente = await InscripcionVacacional.findById(id);
      if (!inscripcionExistente) {
        return res.status(404).json({
          success: false,
          message: 'Inscripción no encontrada'
        });
      }

      const inscripcionActualizada = await InscripcionVacacional.update(id, {
        nombres, apellido_paterno, apellido_materno, fecha_nacimiento,
        ci, genero, telefono, email, nombre_tutor, ci_tutor, telefono_tutor,
        parentesco_tutor, observaciones
      });

      const reqInfo = RequestInfo.extract(req);
      await ActividadLog.create({
        usuario_id: req.user.id,
        accion: 'actualizar_inscripcion_vacacional',
        modulo: 'curso_vacacional',
        tabla_afectada: 'inscripcion_vacacional',
        registro_id: id,
        datos_anteriores: inscripcionExistente,
        datos_nuevos: inscripcionActualizada,
        ip_address: reqInfo.ip,
        user_agent: reqInfo.userAgent,
        resultado: 'exitoso',
        mensaje: `Inscripción actualizada: ${inscripcionExistente.codigo_inscripcion}`
      });

      res.json({
        success: true,
        message: 'Inscripción actualizada exitosamente',
        data: inscripcionActualizada
      });
    } catch (error) {
      console.error('Error al actualizar inscripción:', error);
      res.status(500).json({
        success: false,
        message: 'Error al actualizar inscripción: ' + error.message
      });
    }
  }

  static async eliminarInscripcion(req, res) {
    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const { id } = req.params;

      const inscripcion = await InscripcionVacacional.findById(id);
      if (!inscripcion) {
        await client.query('ROLLBACK');
        return res.status(404).json({
          success: false,
          message: 'Inscripción no encontrada'
        });
      }

      const estadosSinCupo = ['rechazado', 'retirado', 'expirado'];
      if (!estadosSinCupo.includes(inscripcion.estado)) {
        await CursoVacacional.decrementarCupo(inscripcion.curso_vacacional_id, client);
      }
      await InscripcionVacacional.softDelete(id, client);

      await client.query('COMMIT');

      const reqInfo = RequestInfo.extract(req);
      await ActividadLog.create({
        usuario_id: req.user.id,
        accion: 'eliminar_inscripcion_vacacional',
        modulo: 'curso_vacacional',
        tabla_afectada: 'inscripcion_vacacional',
        registro_id: id,
        datos_anteriores: inscripcion,
        ip_address: reqInfo.ip,
        user_agent: reqInfo.userAgent,
        resultado: 'exitoso',
        mensaje: `Inscripción eliminada: ${inscripcion.codigo_inscripcion}`
      });

      res.json({
        success: true,
        message: 'Inscripción eliminada exitosamente'
      });
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('Error al eliminar inscripción:', error);
      res.status(500).json({
        success: false,
        message: 'Error al eliminar inscripción: ' + error.message
      });
    } finally {
      client.release();
    }
  }

  static async obtenerEstadisticas(req, res) {
    try {
      const { periodo_id } = req.params;

      const estadisticas = await InscripcionVacacional.getEstadisticas(periodo_id);

      res.json({
        success: true,
        data: estadisticas
      });
    } catch (error) {
      console.error('Error al obtener estadísticas:', error);
      res.status(500).json({
        success: false,
        message: 'Error al obtener estadísticas: ' + error.message
      });
    }
  }

  static async listarEstudiantesCurso(req, res) {
    try {
      const { curso_id } = req.params;
      const { estado } = req.query;

      const estudiantes = await InscripcionVacacional.findByCurso(
        parseInt(curso_id),
        estado
      );

      res.json({
        success: true,
        data: estudiantes
      });
    } catch (error) {
      console.error('Error al listar estudiantes:', error);
      res.status(500).json({
        success: false,
        message: 'Error al listar estudiantes: ' + error.message
      });
    }
  }

  static async generarReporte(req, res) {
    try {
      const { curso_id } = req.params;
      const { formato } = req.query;

      const curso = await CursoVacacional.findById(curso_id);
      if (!curso) {
        return res.status(404).json({
          success: false,
          message: 'Curso no encontrado'
        });
      }

      const inscritos = await InscripcionVacacional.findByCurso(parseInt(curso_id));

      res.json({
        success: true,
        message: 'Reporte generado',
        data: {
          curso: curso.nombre,
          total_inscritos: inscritos.length,
          inscritos
        }
      });
    } catch (error) {
      console.error('Error al generar reporte:', error);
      res.status(500).json({
        success: false,
        message: 'Error al generar reporte: ' + error.message
      });
    }
  }
}

export default CursoVacacionalController;